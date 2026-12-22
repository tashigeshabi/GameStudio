import { appName } from "@/shared/config/index.js";
import { useEffect, useRef, useState } from "react";

import kiwi from "@brand/logo.svg";

const PAD_BOX = { x: 0, y: 0, width: 104, height: 104 };
const COLUMNS = 52;
/** 所以一局一局一局，一阵装上，就不只是闪亮的标志。 */
const SHORTEST_MS = 900;
const SCATTER_MS = 450;

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const ease = (value: number) => value * value * (3 - 2 * value);
const lerp = (from: number, to: number, amount: number) => from + (to - from) * amount;

function createPadLoader(root: HTMLElement, canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  // 没有画布可以绘制（测试），装货机只显示并隐藏。
  if (!context) {
    const hide = () => { root.hidden = true; };
    return { start: () => { root.hidden = false; }, finish: hide, stop: hide };
  }
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const icon = new Image();
  icon.src = kiwi;
  let dots: { color: string; hx: number; hy: number; sx: number; sy: number; shade: number; delay: number }[] = [];
  let width = 0, height = 0, left = 0, drawn = 0, unit = 0, nameY = 0, fontFamily = "sans-serif";
  let frame = 0, timer = 0, startedAt = 0, leavingAt = 0, running = false;
  let resize: ResizeObserver | undefined;

  const seed = () => {
    width = root.clientWidth;
    height = root.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    fontFamily = getComputedStyle(canvas).fontFamily || fontFamily;
    drawn = Math.min(width * 0.36, 164);
    const scale = drawn / PAD_BOX.width;
    unit = (PAD_BOX.width / COLUMNS) * scale;
    left = width / 2 - drawn / 2;
    const top = height / 2 - (PAD_BOX.height * scale) / 2 - 26;
    nameY = top + PAD_BOX.height * scale + 50;
    if (!icon.naturalWidth) return;
    // 给现有的集合和散射动画做应用艺术的样本。
    const sample = document.createElement("canvas");
    sample.width = sample.height = COLUMNS;
    const paint = sample.getContext("2d");
    if (!paint) return;
    paint.drawImage(icon, 0, 0, COLUMNS, COLUMNS);
    const pixels = paint.getImageData(0, 0, COLUMNS, COLUMNS).data;
    dots = [];
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 100) continue;
      const x = ((i / 4) % COLUMNS) * 2 + 1;
      const y = Math.floor(i / 4 / COLUMNS) * 2 + 1;
      const angle = Math.random() * Math.PI * 2;
      const far = Math.max(width, height) * (0.35 + Math.random() * 0.4);
      dots.push({
        color: "rgb(" + pixels[i] + " " + pixels[i + 1] + " " + pixels[i + 2] + ")",
        hx: left + (x - PAD_BOX.x) * scale,
        hy: top + (y - PAD_BOX.y) * scale,
        shade: 0.9,
        delay: Math.random(),
        sx: width / 2 + Math.cos(angle) * far,
        sy: height / 2 + Math.sin(angle) * far,
      });
    }
  };
  icon.onload = () => { if (running) seed(); };

  const draw = (now: number) => {
    const leaving = leavingAt ? clamp((now - leavingAt) / SCATTER_MS) : 0;
    if (leaving === 1) {
      stop();
      return;
    }
    frame = requestAnimationFrame(draw);
    const reduced = Boolean(still?.matches);
    const elapsed = reduced ? 2 : (now - startedAt) / 1000;
    const band = ((elapsed * 0.6) % 1.5) - 0.25;
    context.clearRect(0, 0, width, height);

    for (const dot of dots) {
      const gathered = ease(clamp(elapsed / 0.7 - dot.delay * 0.45));
      const gone = reduced ? 0 : ease(clamp(leaving * 1.5 - dot.delay * 0.5));
      const x = lerp(lerp(dot.sx, dot.hx, gathered), dot.sx, gone);
      const y = lerp(lerp(dot.sy, dot.hy, gathered), dot.sy, gone);
      const light = reduced ? 0 : Math.exp(-(((dot.hx - left) / drawn - band) ** 2) / 0.012);
      const size = lerp(unit * (0.28 + dot.shade * 0.62), unit * 0.92, light);
      context.globalAlpha = lerp(0.34 + dot.shade * 0.66, 1, light) * gathered * (1 - gone);
      context.fillStyle = dot.color;
      context.fillRect(x - size / 2, y - size / 2, size, size);
    }
    context.globalAlpha = ease(clamp((elapsed - 0.5) / 0.4)) * (1 - leaving);
    context.fillStyle = "rgb(236 236 236)";
    context.font = `600 24px ${fontFamily}`;
    context.textAlign = "center";
    context.fillText(appName, width / 2, nameY);
    context.globalAlpha = 1;
  };

  function stop() {
    running = false;
    cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    resize?.disconnect();
    resize = undefined;
    root.hidden = true;
    root.classList.remove("is-leaving");
    leavingAt = 0;
  }

  return {
    stop,
    start() {
      stop();
      root.hidden = false;
      seed();
      if (typeof ResizeObserver !== "undefined") {
        resize = new ResizeObserver(seed);
        resize.observe(root);
      }
      startedAt = performance.now();
      running = true;
      frame = requestAnimationFrame(draw);
    },
    finish() {
      if (!running || leavingAt) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        leavingAt = performance.now();
        root.classList.add("is-leaving");
      }, Math.max(0, SHORTEST_MS - (performance.now() - startedAt)));
    },
  };
}

/** 覆盖玩家直到 `loading` 转 false，然后散开。 */
export function GameLoader({ loading }: { loading: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const loader = useRef<ReturnType<typeof createPadLoader>>(undefined);
  // React 设置此选项一次；装填器在此之后显示并隐藏自己。
  const [startHidden] = useState(!loading);

  useEffect(() => {
    const current = createPadLoader(root.current!, canvas.current!);
    loader.current = current;
    return () => {
      current.stop();
      loader.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (loading) loader.current?.start();
    else loader.current?.finish();
  }, [loading]);

  return (
    <div ref={root} className="community-loader" aria-hidden="true" hidden={startHidden}>
      <canvas ref={canvas} />
    </div>
  );
}
