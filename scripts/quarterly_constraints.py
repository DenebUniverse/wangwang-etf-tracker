#!/usr/bin/env python3
"""从基金季度报告里读取“单一投资者持有基金份额比例达到或超过 20%”一栏，生成季度约束。

季报这一栏有三种写法，对应五种结论（status）：
  none          写明本季度没有任何单一投资者达到 20%      → 国家队持仓 < 20% × 总份额，可作硬约束
  feeder_only   有表，但列出的只有联接基金                → 同上
  ambiguous     写的是“无需要披露的……情况”              → 措辞有歧义，不作约束
  institution   表里列出了“机构”                          → 不作约束，身份要人工与年报对
  unknown       找不到这一栏，或表格无法识别

用法（一年一个文件）：
  python3 scripts/quarterly_constraints.py --year 2026 --quarters Q1 Q2 Q3 --out official/quarterly_constraints_2026.json
依赖：pdftotext（poppler），不在 PATH 里时用 --pdftotext 或环境变量 PDFTOTEXT 指定。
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
QUARTERS = {'Q1': 1, 'Q2': 2, 'Q3': 3, 'Q4': 4}
UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'


def http_get(url, referer, binary=False, tries=3):
    last = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Referer': referer})
            data = urllib.request.urlopen(req, timeout=60).read()
            return data if binary else data.decode('utf-8', 'replace')
        except OSError as err:
            last = err
            time.sleep(1.5 * (attempt + 1))
    raise last


def quarterly_report(code, year, quarter):
    """在定期报告列表里找某年某季的季报。"""
    url = (f'https://api.fund.eastmoney.com/f10/JJGG?callback=jsonpCallback&fundcode={code}'
           f'&pageIndex=1&pageSize=60&type=3&_={int(time.time())}000')
    raw = http_get(url, f'https://fundf10.eastmoney.com/jjgg_{code}.html')
    payload = json.loads(re.search(r'^[^(]*\((.*)\)\s*;?\s*$', raw, re.S).group(1))
    key = f'{year}年第{QUARTERS[quarter]}季度报告'
    for item in payload.get('Data') or []:
        if key in item['TITLE'] and '摘要' not in item['TITLE']:
            return item
    return None


def read_section(announcement_id, pdftotext):
    """下载季报并取出“单一投资者 ≥20%”一栏的文字（到下一节为止）。"""
    workdir = tempfile.mkdtemp(prefix='fundquarter_')  # 下载的文件单独放一个空目录
    pdf = os.path.join(workdir, 'report.pdf')
    txt = os.path.join(workdir, 'report.txt')
    with open(pdf, 'wb') as fh:
        fh.write(http_get(f'https://pdf.dfcfw.com/pdf/H2_{announcement_id}_1.pdf',
                          'https://fundf10.eastmoney.com/', binary=True))
    subprocess.run([pdftotext, '-layout', pdf, txt], check=True)
    lines = [line.strip() for line in open(txt, encoding='utf-8', errors='replace').read().split('\n')]

    heads = [i for i, line in enumerate(lines)
             if '单一投资者持有基金份额比例' in line and re.match(r'^\d+\.\d+', line)]
    if not heads:  # 有的报告标题和正文不在同一行，退一步找任何提到这一栏的行
        heads = [i for i, line in enumerate(lines) if '单一投资者持有基金份额比例' in line]
    if not heads:
        return []
    block = []
    for line in lines[heads[-1]:heads[-1] + 45]:
        if re.match(r'^\d+\.\d+\s*影响投资者决策', line) or re.match(r'^§\s*\d', line) or '备查文件' in line:
            break
        if line:
            block.append(line)
    return block


def classify(block):
    """数字在版式文本里常被折成两行（如 13,506,7 / 71,238.0），所以不靠完整数字判断有没有表，
    而是看表头关键词；类别只看表格部分，因为风险提示段落里也会出现“机构”字样。"""
    flat = re.sub(r'\s+', '', ''.join(block))
    table = flat.split('产品特有风险')[0]
    if '期初' in table and '申购' in table and '赎回' in table:  # 表头被拆成几行时的最小特征
        # “机构”两个字常被行内容拆开：一行以“机”开头，下一行以“构”开头
        has_institution = '机构' in table or any(re.match(r'^[机构]\s*\d', line) for line in block)
        if has_institution:
            return 'institution'
        return 'feeder_only' if '联接' in table else 'unknown'
    if re.search(r'未有|不存在|无单一投资者|未出现', flat):
        return 'none'
    if '无需要披露' in flat:
        return 'ambiguous'
    return 'unknown'


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--year', type=int, required=True)
    parser.add_argument('--quarters', nargs='+', default=list(QUARTERS), choices=list(QUARTERS))
    parser.add_argument('--codes', nargs='+', default=DEFAULT_CODES)
    parser.add_argument('--out', help='把结果写成 JSON')
    parser.add_argument('--pdftotext', default=os.environ.get('PDFTOTEXT', 'pdftotext'))
    args = parser.parse_args()

    result = {'year': args.year, 'generatedAt': dt.datetime.now().isoformat(timespec='seconds'), 'items': []}
    print('| 代码 | 季报 | 披露日 | 结论 | 原文 |')
    print('|---|---|---|---|---|')
    for quarter in args.quarters:
        for code in args.codes:
            report = quarterly_report(code, args.year, quarter)
            if not report:
                print(f'| {code} | {args.year}{quarter} | 未找到 | unknown | |')
                continue
            block = read_section(report['ID'], args.pdftotext)
            status = classify(block)
            if any('期初份额' in line for line in block):
                quote = '（表格式披露，见报告原文）'
            else:
                quote = next((line for line in block if '情况' in line and '报告期内单一' not in line), block[-1] if block else '')
                quote = re.sub(r'\s+', ' ', quote)[:60]
            print(f"| {code} | {args.year}{quarter} | {report['PUBLISHDATEDesc']} | {status} | {quote} |")
            result['items'].append({'code': code, 'year': args.year, 'quarter': quarter, 'status': status,
                                    'quote': quote, 'report': report['TITLE'], 'publishedAt': report['PUBLISHDATEDesc']})
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, 'w', encoding='utf-8') as fh:
            json.dump(result, fh, ensure_ascii=False, indent=2)
        print(f'\n已写入 {args.out}')


if __name__ == '__main__':
    main()
