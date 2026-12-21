// scripts/plugin-ui-regression.ts 的浏览器半：打开 Electron 中的每个工作的页面，应用船的Chrimium，并写下它找到的东西。
const { app, BrowserWindow } = require('electron');
const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const [jobFile, resultFile] = process.argv.slice(2);
const WIDTH = 1100;
const HEIGHT = 800;
const TALLEST = 4000;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const deadline = setTimeout(() => { console.error('Panel regression check timed out'); app.exit(2); }, 360_000);
app.on('window-all-closed', () => {});
// 软件渲染器的图片每次都出场相同， CI 没有 GPU。
app.disableHardwareAcceleration();

/** 等待页面停止更改：两张连续图片，画面像素相同。 */
async function settledPicture(contents) {
  let image = await contents.capturePage();
  for (let tries = 0; tries < 30; tries++) {
    await sleep(150);
    const next = await contents.capturePage();
    if (next.toBitmap().equals(image.toBitmap())) return next;
    image = next;
  }
  return image;
}

/**
 * 页面的每个封闭标签，按文档顺序排列：报告的名称和要显示的内容，先是外标签。每个标签都从页面的起始状态显示，因此一张图片不依赖于最后一张。
 */
const CLOSED_TABS = `(() => {
  const groups = [...document.querySelectorAll('omg-tabs')];
  const start = groups.map((group) => group.value);
  window.__omgRegressionTabs = { groups, start };
  const seen = new Set();
  return groups.flatMap((group, at) =>
    [...group.children].filter((tab) => tab.localName === 'omg-tab' && tab.hidden && !tab.hasAttribute('disabled')).flatMap((tab) => {
      const open = [[at, tab.getAttribute('name')]];
      for (let outer = group.parentElement?.closest('omg-tab'); outer; outer = outer.parentElement?.closest('omg-tab')) {
        // Tabs inside a disabled tab never show, so they get no picture.
        if (outer.hasAttribute('disabled')) return [];
        if (outer.parentElement?.localName === 'omg-tabs') open.unshift([groups.indexOf(outer.parentElement), outer.getAttribute('name')]);
      }
      const path = open.map(([, name]) => name).join(' / ');
      // Groups can repeat a path, and a numbered one can match another name, so count until it's new.
      let label = path;
      for (let count = 2; seen.has(label); count++) label = path + ' #' + count;
      seen.add(label);
      return [{ label, open }];
    }),
  );
})()`;
const showTab = (open) => `(() => {
  const { groups, start } = window.__omgRegressionTabs;
  groups.forEach((group, at) => { group.value = start[at]; });
  for (const [at, name] of ${JSON.stringify(open)}) groups[at].value = name;
})()`;

async function runJob(job, origins) {
  const issues = [];
  const window = new BrowserWindow({ show: false, width: WIDTH, height: HEIGHT, useContentSize: true, enableLargerThanScreen: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const contents = window.webContents;
  contents.setFrameRate(10);
  // 每个运行都有自己的端口，所以地址可以让每个消息都变新。
  const plain = (text) => origins.reduce((all, origin) => all.split(origin).join('<origin>'), text);
  contents.on('console-message', (details) => {
    if (details.level === 'error') issues.push(`console: ${plain(details.message)}`);
  });
  contents.on('render-process-gone', (_event, details) => issues.push(`the page crashed: ${details.reason}`));
  await contents.loadURL(job.url);
  // 应用显示一个框架在3秒内，无论它的页面是否连接。
  let connected = false;
  for (let waited = 0; waited < 3000 && !connected; waited += 100) {
    connected = await contents.executeJavaScript('window.pluginReady === true');
    if (!connected) await sleep(100);
  }
  await sleep(700);
  const frame = contents.mainFrame.frames[0];
  if (!frame) issues.push('the page has no frame');
  else {
    const undefinedTags = await frame.executeJavaScript(`[...new Set([...document.querySelectorAll('*')].map((element) => element.localName).filter((name) => name.startsWith('omg-') && !customElements.get(name)))]`);
    for (const tag of undefinedTags) issues.push(`<${tag}> never registered`);
  }
  /** 绘制当前版面，并报告其上，自上次报告以来出现什么问题。 */
  const report = async (scenario, target) => {
    if (frame) {
      // 一张页子至少和它的窗口一样高，所以最后一幅图片的高度会延续下去。
      window.setContentSize(WIDTH, HEIGHT);
      await sleep(300);
      const height = await frame.executeJavaScript('Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)');
      window.setContentSize(WIDTH, Math.min(TALLEST, Math.max(HEIGHT, height)));
      await sleep(300);
      // 过渡结束；重复的开始停止，因为它在另一个地方的旋转器不是改变。文档列表中将它的阴影树，组件的旋转器所在的地方。
      await frame.executeJavaScript(`(function settle(root) {
        for (const animation of root.getAnimations()) {
          if (animation.effect?.getComputedTiming().iterations === Infinity) { animation.pause(); animation.currentTime = 0; }
          else animation.finish();
        }
        for (const element of root.querySelectorAll('*')) if (element.shadowRoot) settle(element.shadowRoot);
      })(document)`);
    }
    const image = await settledPicture(contents);
    let file;
    if (image.isEmpty()) issues.push(`the page drew nothing${scenario === job.scenario ? '' : ` (${scenario})`}`);
    else {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, image.toPNG());
      file = target;
    }
    return { plugin: job.plugin, panel: job.panel, ...(scenario ? { scenario } : {}), appearance: job.appearance, connected, issues: [], ...(file ? { file } : {}) };
  };
  const results = [await report(job.scenario, job.file)];
  // 闭页标签没有绘制，因此每个页面的标签都得到自己的图片。
  const closed = frame ? await frame.executeJavaScript(CLOSED_TABS) : [];
  for (const { label, open } of closed) {
    await frame.executeJavaScript(showTab(open));
    await sleep(100);
    // 一个名字可以持有任何东西，两个只能在文件名字不能持有的情况下有差异。
    const safe = createHash('sha256').update(label).digest('hex').slice(0, 12);
    results.push(await report([job.scenario, `tab ${label}`].filter(Boolean).join(', '), job.file.replace(/(\.[^.]+\.png)$/, `-tab-${safe}$1`)));
  }
  // 任何错误可能随时都会出现，所以出错的属于页面，而不是下一个图片的任何一个。
  results[0].issues = [...new Set(issues)];
  window.destroy();
  return results;
}

app.whenReady().then(async () => {
  try {
    const { jobs, origins, profile } = JSON.parse(await readFile(jobFile, 'utf8'));
    app.setPath('userData', profile);
    const results = [];
    // 每个页面都有自己的窗口。重叠它们的沉淀等待，最多有两个铬渲染器一次捕捉全高的图片。
    for (let i = 0; i < jobs.length; i += 2) {
      const pages = await Promise.all(jobs.slice(i, i + 2).map(job => runJob(job, origins)));
      results.push(...pages.flat());
    }
    await writeFile(resultFile, JSON.stringify(results));
    clearTimeout(deadline);
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
