#!/usr/bin/env node
// 无 GUI 的小程序上传/预览：官方 miniprogram-ci，不需要下载微信开发者工具。
//
// 一次性准备（只能由项目管理员做）：
//   1. mp.weixin.qq.com → 开发管理 → 开发设置 → 小程序代码上传密钥：开启并下载 .key 文件
//   2. 密钥放在仓库外（不要提交进 git），默认找 ~/.config/wechat/private.upload.key，
//      也可以用环境变量 MINIAPP_KEY 指定路径
//   3. cd miniprogram/tool && npm install
//
// 用法：
//   node ci.mjs preview                    真机预览：生成二维码 png，项目成员用微信扫码立即在手机上运行
//   node ci.mjs upload -v 1.0.0            上传为后台“开发版本”，再到网页后台设为体验版
//   node ci.mjs upload -v 1.0.0 -m "备注"   -v 不传时用“日期-时分”做版本号
//
// 说明：真机预览的二维码只有项目成员（管理员/开发者/体验成员）扫了有效；
// 给普通体验成员测试走 upload + 后台设为体验版。
// 哪天需要在模拟器里断点调试页面渲染，再装 GUI 开发者工具不迟。

import ci from 'miniprogram-ci';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.join(TOOL_DIR, '..'); // project.config.json 所在目录
// 密钥依次找：环境变量 MINIAPP_KEY、~/.config/wechat/private.upload.key、~/.config/wechat/upload.key
const KEY_CANDIDATES = [
  process.env.MINIAPP_KEY,
  path.join(os.homedir(), '.config/wechat/private.upload.key'),
  path.join(os.homedir(), '.config/wechat/upload.key'),
].filter(Boolean);
const KEY_PATH = KEY_CANDIDATES.find((p) => fs.existsSync(p)) ?? KEY_CANDIDATES[0];

const args = process.argv.slice(2);
const command = args[0];
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const pad = (n) => String(n).padStart(2, '0');

async function main() {
  if (command !== 'preview' && command !== 'upload') {
    console.error('用法：node ci.mjs preview | upload [-v 版本号] [-m 备注]');
    process.exit(2);
  }
  if (!fs.existsSync(KEY_PATH)) {
    console.error(
      `找不到上传密钥，依次找过：\n${KEY_CANDIDATES.map((p) => `  ${p}`).join('\n')}\n` +
      '到 mp.weixin.qq.com → 开发管理 → 开发设置 → 小程序代码上传密钥 下载，\n' +
      '放到上面这个路径，或用环境变量 MINIAPP_KEY 指定。密钥不要提交进仓库。',
    );
    process.exit(2);
  }

  const project = new ci.Project({
    appid: 'wx5528ba673d74da96',
    type: 'miniProgram',
    projectPath: PROJECT_DIR,
    privateKeyPath: KEY_PATH,
    ignores: ['node_modules/**/*'],
  });
  // 和 miniprogram/project.config.json 里的 setting 一致：ES6 转 ES5、增强编译、压缩
  const setting = { es6: true, enhance: true, minified: true };
  const desc = flag('-m') ?? '汪汪队持仓跟踪';

  if (command === 'preview') {
    const dest = path.join(TOOL_DIR, 'preview-qr.png');
    await ci.preview({ project, desc, setting, qrcodeFormat: 'image', qrcodeOutputDest: dest });
    console.log(`真机预览二维码已生成：${dest}\n用微信扫码即可在手机上运行。`);
    return;
  }

  const now = new Date();
  const version = flag('-v') ?? `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  await ci.upload({ project, version, desc, setting });
  console.log(`上传完成：版本 ${version}。\n到 mp.weixin.qq.com → 版本管理，把这次上传设为体验版。`);
}

main().catch((err) => {
  console.error(`失败：${err.message ?? err}`);
  process.exit(1);
});
