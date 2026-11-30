#!/usr/bin/env python3
"""从基金定期报告里抽取“国家队”持仓，生成官方锚点（TRUTH 层）。

流程
  1. 东方财富基金公告接口列出某只基金的定期报告（type=3），找到指定报告期
  2. 下载报告 PDF 到独立的临时目录，用 pdftotext 转成带版式的文本
  3. 定位“期末上市基金前十名持有人”表，挑出国家队相关主体
  4. 打印 Markdown 表；加 --out 时同时写 JSON

用法（server.mjs 会读取 official/holdings/ 下的这些文件）
  python3 scripts/official_holders.py --period 2025年年度报告 --out official/holdings/official_holding_2025_annual.json
  python3 scripts/official_holders.py --period 2025年中期报告 --codes 510300 510050

依赖：pdftotext（poppler）。不在 PATH 里时用 --pdftotext 或环境变量 PDFTOTEXT 指定。
注意：2026 年中期报告起已不再披露具名的前十名持有人（证监会 2026 年修订了定期报告披露准则），
      这类报告会显示“未找到持有人表”，属正常情况。
"""

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import tempfile
import time
import urllib.request

DEFAULT_CODES = ['510050', '510300', '510310', '510330', '159919', '510500', '512100', '159915', '588080']
# 顺序有意义：先匹配更具体的主体（资管计划），再匹配公司本身
ENTITIES = [
    ('汇金资管计划', r'单一资产管理计划'),
    ('中央汇金投资', r'汇金投资'),
    ('中央汇金资管', r'汇金资产管理|汇金资管'),
    ('中国证金', r'证券金融|证金'),
    ('中国诚通', r'诚通'),
    ('国新投资', r'国新|诚旸'),  # 北京诚旸投资是国新控股旗下主体
]
# 判定一行是否属于国家队用的宽口径关键词（比 ENTITIES 的细分更宽）
TOKEN = re.compile(r'汇金|证券金融|证金|诚通|国新|诚旸')
UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'
# “持有份额 + 占比”，占比后面的 % 有的报告有、有的没有
ROW = re.compile(r'(\d{1,3}(?:,\d{3}){2,})(?:\.00)?\s+(\d{1,2}\.\d{2})\s*%?')
AMOUNT = re.compile(r'\d{1,3}(?:,\d{3})+(?:\.\d+)?')
# 各家基金公司写期末净值的措辞不一样，逐个兜底
NAV_PATTERNS = (
    r'报告截止日.*?基金份额净值\s*([\d.]+)\s*元',
    r'本基金份额净值为\s*([\d.]+)\s*元',
    r'^期末基金份额净值\s+([\d.]+)',
    r'本期末基金份额净值\s+([\d.]+)',
)


def http_get(url, referer, binary=False, tries=3):
    last = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Referer': referer})
            data = urllib.request.urlopen(req, timeout=60).read()
            return data if binary else data.decode('utf-8', 'replace')
        except OSError as err:  # 网络抖动就重试，别的问题直接抛
            last = err
            time.sleep(1.5 * (attempt + 1))
    raise last


def find_report(code, period):
    """在定期报告列表里找指定报告期（跳过摘要版）。"""
    url = (f'https://api.fund.eastmoney.com/f10/JJGG?callback=jsonpCallback&fundcode={code}'
           f'&pageIndex=1&pageSize=60&type=3&_={int(time.time())}000')
    raw = http_get(url, f'https://fundf10.eastmoney.com/jjgg_{code}.html')
    payload = json.loads(re.search(r'^[^(]*\((.*)\)\s*;?\s*$', raw, re.S).group(1))
    for item in payload.get('Data') or []:
        if period in item['TITLE'] and '摘要' not in item['TITLE']:
            return item
    return None


def report_text(announcement_id, pdftotext):
    """下载 PDF 并转文本。返回 (文本行列表, 期末份额总额, 期末净值)。"""
    workdir = tempfile.mkdtemp(prefix='fundreport_')  # 下载的文件单独放一个空目录
    pdf = os.path.join(workdir, 'report.pdf')
    txt = os.path.join(workdir, 'report.txt')
    with open(pdf, 'wb') as fh:
        fh.write(http_get(f'https://pdf.dfcfw.com/pdf/H2_{announcement_id}_1.pdf',
                          'https://fundf10.eastmoney.com/', binary=True))
    subprocess.run([pdftotext, '-layout', pdf, txt], check=True)
    lines = [line.strip() for line in open(txt, encoding='utf-8', errors='replace').read().split('\n')]

    total = None
    for line in lines:
        if '本报告期期末基金份额总额' in line:
            nums = AMOUNT.findall(line)
            total = int(float(nums[-1].replace(',', ''))) if nums else total
    nav = None
    for pattern in NAV_PATTERNS:
        for line in lines:
            m = re.search(pattern, line)
            if m:
                nav = float(m.group(1))
        if nav:
            break
    return lines, total, nav


def classify(name):
    for label, pattern in ENTITIES:
        if re.search(pattern, name):
            return label
    return None


def holder_rows(lines):
    """解析“前十名持有人”表。表里持有人名称常被折成两三行，例如：
         中央汇金资产管理有               易方达基金－中央汇金资产管理有
       1          37,858,474,974.00  42.62     4  限责任公司－…－汇金资  190,080,598.00  1.00
         限责任公司                       管单一资产管理计划
    判定某行是不是国家队，只看它自己的名称片段：数字行里数字前面的文字，
    没有的话再看紧挨着的上一行（纯文字行才是）。确认之后再把相邻的纯文字行
    拼起来细分主体 —— 先判定后拼接，避免把隔壁的券商、保险并进来。"""
    heads = [i for i, line in enumerate(lines)
             if '前十名持有人' in line and re.match(r'^\d+\.\d+', line)]
    if not heads:
        return None
    rows = []
    block = lines[heads[-1]:heads[-1] + 70]
    plain = lambda s: bool(s) and not re.search(r'\d', s)  # 纯文字行 = 名称的一部分
    for i, line in enumerate(block):
        if line.startswith('注：'):
            break
        m = ROW.search(line)
        if not m:
            continue
        before = block[i - 1] if i > 0 else ''
        after = block[i + 1] if i + 1 < len(block) else ''
        inline = re.sub(r'^\d{1,2}\s*', '', line[:m.start()]).strip()
        head = inline or (before if plain(before) else '')
        if not TOKEN.search(head):
            continue
        name = (before if plain(before) else '') + inline + (after if plain(after) else '')
        entity = classify(name)
        if entity:
            rows.append({'entity': entity, 'shares': int(m.group(1).replace(',', '')), 'pct': float(m.group(2))})
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--period', required=True, help='报告期关键字，如“2025年年度报告”')
    parser.add_argument('--codes', nargs='+', default=DEFAULT_CODES, help='基金代码，默认 6 只标的')
    parser.add_argument('--out', help='把结果写成 JSON')
    parser.add_argument('--pdftotext', default=os.environ.get('PDFTOTEXT', 'pdftotext'))
    args = parser.parse_args()

    # 报告期对应的截止日：年报是 12-31，中报是 06-30；server.mjs 用它把锚点对到交易日
    matched = re.search(r'(\d{4})年(年度|中期)报告', args.period)
    period_end = None
    if matched:
        period_end = f'{matched.group(1)}-12-31' if matched.group(2) == '年度' else f'{matched.group(1)}-06-30'
    result = {'period': args.period, 'periodEnd': period_end,
              'generatedAt': dt.datetime.now().isoformat(timespec='seconds'), 'reports': {}}
    print('| 代码 | 报告 | 披露日 | 期末总份额(亿份) | 国家队主体 | 持有份额(亿份) | 占比 | 市值(亿元) |')
    print('|---|---|---|---|---|---|---|---|')
    for code in args.codes:
        report = find_report(code, args.period)
        if not report:
            print(f'| {code} | 未找到该报告期 | | | | | | |')
            continue
        lines, total, nav = report_text(report['ID'], args.pdftotext)
        rows = holder_rows(lines) or []
        entry = {'title': report['TITLE'], 'publishedAt': report['PUBLISHDATEDesc'], 'announcementId': report['ID'],
                 'totalShares': total, 'nav': nav, 'holders': rows}
        result['reports'][code] = entry
        if not rows:
            note = '未找到持有人表' if holder_rows(lines) is None else '前十名中无国家队主体'
            print(f"| {code} | {report['TITLE'][-9:]} | {report['PUBLISHDATEDesc']} | {(total or 0) / 1e8:.2f} | {note} | | | |")
            continue
        for row in rows:
            value = row['shares'] * nav / 1e8 if nav else None
            print(f"| {code} | {report['TITLE'][-9:]} | {report['PUBLISHDATEDesc']} | {total / 1e8:.2f} | {row['entity']} "
                  f"| {row['shares'] / 1e8:.2f} | {row['pct']:.2f}% | {f'{value:.1f}' if value else '—'} |")

    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, 'w', encoding='utf-8') as fh:
            json.dump(result, fh, ensure_ascii=False, indent=2)
        print(f'\n已写入 {args.out}')


if __name__ == '__main__':
    main()
