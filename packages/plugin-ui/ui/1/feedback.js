// 反馈：状态行，横幅，日志和步骤列表。
import { OmgElement, css, define, filled, text } from "./base.js";

const TONES = css(`
  :host { --tone: var(--color-border-strong); --tone-fill: var(--tone); }
  :host([tone="good"]) { --tone: var(--color-success); }
  /* Radix Amber 11 for foregrounds; Amber 9 for tinted surfaces. */
  :host([tone="warning"]) { --tone: light-dark(#ab6400, #ffca16); --tone-fill: #ffc53d; }
  :host([tone="bad"]) { --tone: var(--color-danger); }
  /* The plugin's brand colour marks progress only; information is the app's accent. */
  :host([tone="info"]) { --tone: var(--color-accent); }
  :host([tone="busy"]) { --tone: var(--omg-accent, var(--color-accent)); }
`);

/** 赋予元素一个活区域角色，除非页面选择一个。 */
function announce(element, role) {
  if (!element.hasAttribute("role") || element.dataset.omgRole === element.getAttribute("role")) {
    element.setAttribute("role", role);
    element.dataset.omgRole = role;
  }
}

/**
 * `<omg-status tone="neutral|good|warning|bad|busy">`：在彩色点后出现"运行"等短态，或忙碌时出现旋转器，是活区域，所以读出变化。
 * @attr {"neutral" | "good" | "warning" | "bad" | "busy"} tone - 默认中立。
 * @slot - 简要描述当前状态。
 * @part indicator - 圆点。
 * @part spinner - 工作繁忙时，旋转器会显示。
 * @part label - 当前状态。
 * @cssprop --omg-accent - 插件的品牌颜色，为忙碌的旋转器。
 */
class OmgStatus extends OmgElement {
  static observedAttributes = ["tone"];
  static styles = [
    TONES,
    css(`
      :host { display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; }
      .dot { width: 8px; height: 8px; flex: none; border-radius: var(--radius-pill); background: var(--tone); }
      .spinner { color: var(--tone); }
    `),
  ];
  static template = `<span class="dot" part="indicator"></span><span class="spinner" part="spinner" hidden></span><span part="label"><slot></slot></span>`;

  update() {
    announce(this, "status");
    const busy = this.getAttribute("tone") === "busy";
    this.part("indicator").hidden = busy;
    this.part("spinner").hidden = !busy;
  }
}

/**
 * `<omg-banner tone="info|good|warning|bad" heading>`：一个横跨页面的讯息，如失败和对此如何处置。槽：消息，和 `actions`。A `bad` 横幅是一个提醒；其他都是状态。
 * @attr {"info" | "good" | "warning" | "bad"} tone - 默认的平庸。
 * @attr {string} heading - 信息上面的题目。
 * @slot - 腾讯。
 * @slot actions - 消息后按键。
 * @part heading - 题曰。
 * @part message - 腾讯。
 * @part actions - 按钮行；空时隐藏。
 */
class OmgBanner extends OmgElement {
  static observedAttributes = ["tone", "heading"];
  static styles = [
    TONES,
    css(`
      :host { --tone: var(--color-text-tertiary); display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3);
        padding: var(--space-3); border-radius: var(--radius-md);
        background: color-mix(in srgb, var(--tone-fill) 12%, transparent); }
      .content { flex: 1 1 240px; min-width: 0; display: grid; gap: var(--space-1); overflow-wrap: anywhere; }
      .heading { margin: 0; font-weight: var(--weight-semibold); color: var(--tone); }
      :host(:not([tone])) .heading { color: var(--color-text); }
      .actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
      /* A see-through button turns muddy on the banner's colour. */
      ::slotted(omg-button:not([variant])), ::slotted(omg-command-button:not([variant])) { --_button-background: var(--color-surface); }
    `),
  ];
  static template = `
    <div class="content"><p class="heading" part="heading"></p><div class="message" part="message"><slot></slot></div></div>
    <div class="actions" part="actions"><slot name="actions"></slot></div>`;

  constructor() {
    super();
    this.shadowRoot.addEventListener("slotchange", () => this.update());
  }

  update() {
    announce(this, this.getAttribute("tone") === "bad" ? "alert" : "status");
    text(this.part("heading"), this.getAttribute("heading"));
    this.part("actions").hidden = !filled(this.shadowRoot.querySelector('slot[name="actions"]'));
  }
}

/**
 * `<omg-log empty="No lines yet." follow>`：app的单空类型中输出的行，滚动过 `--omg-log-height` (280px)。它的文本是其内容，或者设置 `text`。它与 `follow` 一起，除非个人向上滚动，否则它会保持最新的行。
 * @attr {string} empty - 以无行所说。
 * @attr {boolean} follow - 保持最新的线条查看。
 * @prop {string} text - 其行脉。
 * @slot - 它的线条，作为文本。
 * @part log - 线条；隐藏与无。
 * @part empty - 文本显示时无行。
 * @cssprop [--omg-log-height=280px] - 其卷卷前长多高。
 */
class OmgLog extends OmgElement {
  static observedAttributes = ["empty"];
  static styles = [
    css(`
      :host { display: block; }
      pre {
        margin: 0; max-height: var(--omg-log-height, 280px); overflow: auto; padding: var(--space-2) var(--space-3);
        border-radius: var(--radius-md); background: var(--color-stage); box-shadow: inset 0 0 0 1px var(--color-border);
        font-family: var(--font-mono); font-size: var(--text-sm); line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere;
      }
      .empty { margin: 0; padding: var(--space-2) 0; color: var(--color-text-tertiary); }
    `),
  ];
  static template = `<pre part="log" tabindex="0"><slot></slot></pre><p class="empty" part="empty"></p>`;

  #observer = new MutationObserver(() => this.update());
  #atEnd = true;

  constructor() {
    super();
    const log = this.part("log");
    log.addEventListener("scroll", () => {
      this.#atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
    });
  }

  get text() {
    return this.textContent;
  }

  set text(value) {
    this.textContent = value ?? "";
  }

  connectedCallback() {
    this.#observer.observe(this, { childList: true, characterData: true, subtree: true });
    super.connectedCallback();
  }

  disconnectedCallback() {
    this.#observer.disconnect();
  }

  update() {
    const empty = !this.textContent;
    this.part("log").hidden = empty;
    text(this.part("empty"), empty ? this.getAttribute("empty") : "");
    if (!empty && this.hasAttribute("follow") && this.#atEnd) {
      const log = this.part("log");
      log.scrollTop = log.scrollHeight;
    }
  }
}

const CHECK = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/**
 * `<omg-steps>`：一个流的阶梯，按顺序编号。每个阶梯都是 `<omg-step heading state="pending|current|done|error" open>`；一个当前或失败的阶梯显示了其内容， `open` 在任意状态下显示。Slots of a step： `summary`，总是在其标题下显示，以及其内容。
 * @slot - 它的 `omg-step` 元素。
 */
class OmgSteps extends OmgElement {
  static styles = [css(`:host { display: flex; flex-direction: column; }`)];
  static template = `<slot></slot>`;

  constructor() {
    super();
    this.shadowRoot.addEventListener("slotchange", () => this.update());
  }

  update() {
    this.setAttribute("role", "list");
    const steps = [...this.children].filter((child) => child.localName === "omg-step");
    steps.forEach((step, index) => step.setAttribute("number", String(index + 1)));
  }
}

/**
 * `<omg-step heading state open>`： `omg-steps` 流的一步。
 * @attr {string} heading - 台阶的功用。
 * @attr {"pending" | "current" | "done" | "error"} state - 默认待决。
 * @attr {boolean} open - 显示其内容在任意状态。
 * @attr {string} number - 它在流中的位置， `omg-steps` 设置。
 * @slot summary - 总是显示在标题下，比如一个完成的一步做了什么。
 * @slot - 步骤在当前或失败时显示什么。
 * @part marker - 数字，检查或失败标记。
 * @part heading - 标题。
 * @part summary - 摘要；空时隐藏。
 * @part body - 内容。
 */
class OmgStep extends OmgElement {
  static observedAttributes = ["heading", "state", "open", "number"];
  static styles = [
    css(`
      :host { display: grid; grid-template-columns: 24px 1fr; column-gap: var(--space-3); }
      .marker {
        position: relative; display: flex; justify-content: center;
      }
      .badge {
        position: relative; z-index: 1; width: 24px; height: 24px; display: grid; place-items: center;
        border-radius: var(--radius-pill); box-shadow: inset 0 0 0 1px var(--color-border); color: var(--color-text-secondary);
        font-size: var(--text-xs); font-weight: var(--weight-semibold); font-variant-numeric: tabular-nums;
      }
      .marker::after {
        content: ""; position: absolute; top: 28px; bottom: 4px; width: 1px; background: var(--color-border);
      }
      :host(:last-of-type) .marker::after { display: none; }
      :host([state="current"]) .badge { background: var(--color-ink); box-shadow: none; color: var(--color-on-ink); }
      :host([state="done"]) .badge { background: color-mix(in srgb, var(--color-success) 16%, transparent); box-shadow: none; color: var(--color-success); }
      :host([state="error"]) .badge { background: color-mix(in srgb, var(--color-danger) 16%, transparent); box-shadow: none; color: var(--color-danger); }
      .content { min-width: 0; display: grid; gap: var(--space-1); padding-bottom: var(--space-6); }
      :host(:last-of-type) .content { padding-bottom: 0; }
      .heading { margin: 0; min-height: 24px; display: flex; align-items: center; font-weight: var(--weight-medium); }
      :host([state="pending"]) .heading, :host(:not([state])) .heading { color: var(--color-text-secondary); }
      .summary { color: var(--color-text-secondary); }
      .body { display: flex; flex-direction: column; gap: var(--space-3); padding-top: var(--space-2); }
    `),
  ];
  static template = `
    <div class="marker"><span class="badge" part="marker"></span></div>
    <div class="content">
      <p class="heading" part="heading"></p>
      <div class="summary" part="summary"><slot name="summary"></slot></div>
      <div class="body" part="body"><slot></slot></div>
    </div>`;

  constructor() {
    super();
    this.shadowRoot.addEventListener("slotchange", () => this.update());
  }

  update() {
    this.setAttribute("role", "listitem");
    const state = this.getAttribute("state") ?? "pending";
    if (state === "current") this.setAttribute("aria-current", "step");
    else this.removeAttribute("aria-current");
    const badge = this.part("marker");
    if (state === "done") badge.innerHTML = CHECK;
    else badge.textContent = state === "error" ? "!" : (this.getAttribute("number") ?? "");
    text(this.part("heading"), this.getAttribute("heading"));
    this.part("summary").hidden = !filled(this.shadowRoot.querySelector('slot[name="summary"]'));
    this.part("body").hidden = !(state === "current" || state === "error" || this.hasAttribute("open"));
  }
}

/**
 * `<omg-badge tone>`：一个关于什么是或是什么是站立的短标签。
 * @attr {"neutral" | "info" | "good" | "warning" | "bad"} tone - 它的颜色；默认中性。
 * @slot - 标签。
 */
class OmgBadge extends OmgElement {
  static styles = [
    TONES,
    css(`
      :host {
        --tone: var(--color-text-secondary); display: inline-flex; align-items: center; height: 20px; padding: 0 7px; width: fit-content;
        border-radius: var(--radius-pill); background: color-mix(in srgb, var(--tone-fill) 16%, transparent); color: var(--tone);
        font-size: var(--text-xs); font-weight: var(--weight-medium); white-space: nowrap;
      }
    `),
  ];
  static template = `<slot></slot>`;
}

/**
 * `<omg-progress value max label>`：东西有多远，或者在没有人知道的情况下移动的酒吧。
 * @attr {number} value - 离这里有多远，没有它，酒吧就动了。
 * @attr {number} max - 完成的意味着什么；默认是100。
 * @attr {string} label - 正在做的，在酒吧上面，为屏幕阅读器。
 * @part label - 标签；空时隐藏。
 * @part track - 整个酒吧。
 * @part bar - 完成的部分已经完成。
 */
class OmgProgress extends OmgElement {
  static observedAttributes = ["value", "max", "label"];
  static styles = [
    css(`
      :host { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
      .label { color: var(--color-text-secondary); font-size: var(--text-sm); }
      .track { height: 4px; overflow: hidden; border-radius: 2px; background: var(--color-border-strong); }
      .bar { height: 100%; border-radius: inherit; background: var(--color-ink); transition: width var(--duration-base) var(--ease-out); }
      @keyframes omg-progress { from { translate: -100%; } to { translate: 250%; } }
      .bar.moving { width: 40%; animation: omg-progress 1.4s ease-in-out infinite; }
    `),
  ];
  static template = `<span class="label" part="label"></span><div class="track" part="track" role="progressbar"><div class="bar" part="bar"></div></div>`;

  update() {
    const track = this.part("track");
    const bar = this.part("bar");
    const label = this.getAttribute("label");
    text(this.part("label"), label);
    if (label) track.setAttribute("aria-label", label);
    else track.removeAttribute("aria-label");
    const given = this.getAttribute("value");
    const value = given === null || given === "" ? NaN : Number(given);
    // 上限为无限额正数的，则算作默认值。
    const givenMax = Number(this.getAttribute("max"));
    const max = Number.isFinite(givenMax) && givenMax > 0 ? givenMax : 100;
    const known = Number.isFinite(value);
    bar.classList.toggle("moving", !known);
    if (known) {
      const done = Math.min(Math.max(value, 0), max);
      bar.style.width = `${(done / max) * 100}%`;
      track.setAttribute("aria-valuenow", String(done));
      track.setAttribute("aria-valuemax", String(max));
    } else {
      bar.style.removeProperty("width");
      track.removeAttribute("aria-valuenow");
      track.removeAttribute("aria-valuemax");
    }
  }
}

define("omg-status", OmgStatus);
define("omg-banner", OmgBanner);
define("omg-log", OmgLog);
define("omg-steps", OmgSteps);
define("omg-step", OmgStep);
define("omg-badge", OmgBadge);
define("omg-progress", OmgProgress);
