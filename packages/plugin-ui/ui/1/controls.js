// 控制：按钮，命令按钮，以及可折叠的内容。
import { connect } from "../../plugin-ui.js";
import { OmgElement, css, define, text } from "./base.js";

// 开始聆听应用的端口：当页面加载时，应用发送一次，一个页面可能会使用这些组件而不连接自己。
const connection = connect();

const BUTTON = css(`
  :host { display: inline-flex; vertical-align: middle; max-width: 100%; }
  button {
    display: inline-flex; align-items: center; justify-content: center; gap: var(--space-2); width: 100%;
    height: 30px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-md);
    background: var(--_button-background, var(--color-hover)); color: var(--color-text);
    font: inherit; font-weight: var(--weight-medium); white-space: nowrap; cursor: pointer;
    transition: background var(--duration-fast), opacity var(--duration-fast);
  }
  button:not(:disabled):hover { background: var(--color-selected); }
  :host([variant="primary"]) button { background: var(--color-ink); color: var(--color-on-ink); }
  :host([variant="primary"]) button:not(:disabled):hover { background: var(--color-ink); opacity: 0.88; }
  :host([variant="ghost"]) button { background: transparent; }
  :host([variant="ghost"]) button:not(:disabled):hover { background: var(--color-hover); }
  :host([variant="danger"]) button { color: var(--color-danger); }
  button:disabled { opacity: 0.4; cursor: default; }
  button[aria-busy="true"] { opacity: 0.7; cursor: progress; }
`);

/**
 * `<omg-button variant="secondary|primary|ghost|danger" disabled busy>`：应用的按钮。主机为墨水；每个视图有一个。忙的按钮显示旋转器，并且不点击。
 * @attr {"secondary" | "primary" | "ghost" | "danger"} variant - 默认为二级。
 * @attr {boolean} disabled - 无需点击。
 * @attr {boolean} busy - 显示旋转器，并且不点击。
 * @prop {boolean} disabled - `disabled` 属性。
 * @prop {boolean} busy - `busy` 属性。
 * @slot - 标签。
 * @part button - 按钮。
 * @part spinner - 工作繁忙时，旋转器会显示。
 */
class OmgButton extends OmgElement {
  static observedAttributes = ["variant", "disabled", "busy"];
  static delegatesFocus = true;
  static styles = [BUTTON];
  static template = `<button part="button" type="button"><span class="spinner" part="spinner" hidden></span><slot></slot></button>`;

  constructor() {
    super();
    // 禁用或忙碌的按钮都未报告点击。
    this.addEventListener(
      "click",
      (event) => {
        if (this.#inactive()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true },
    );
  }

  get disabled() {
    return this.hasAttribute("disabled");
  }

  set disabled(value) {
    this.toggleAttribute("disabled", Boolean(value));
  }

  get busy() {
    return this.hasAttribute("busy");
  }

  set busy(value) {
    this.toggleAttribute("busy", Boolean(value));
  }

  /** 按钮是否现在不点击；命令按钮是否添加了它自己的理由。 */
  blocked() {
    return false;
  }

  #inactive() {
    return this.disabled || this.busy || this.blocked();
  }

  update() {
    const button = this.part("button");
    button.disabled = this.disabled || (!this.busy && this.blocked());
    button.setAttribute("aria-busy", String(this.busy));
    // 一个忙碌的按钮保持其焦点，所以它保持了启用但惰性。
    button.setAttribute("aria-disabled", String(this.#inactive()));
    this.part("spinner").hidden = !this.busy;
  }
}

/**
 * `<omg-disclosure heading open disabled>`：带有显示或隐藏内容的首箭头的普通标题行。关闭时，将内容挂载，当焦点在内部时返回焦点到按钮中。Enter and Space 使用按钮的本地激活。
 * @attr {string} heading - 按钮的标签。
 * @attr {boolean} open - 显示内容；默认关闭。
 * @attr {boolean} disabled - 禁用按钮，而不改变内容的状态。
 * @prop {boolean} open - `open` 属性；设置它不会释放一个事件。
 * @prop {boolean} disabled - `disabled` 属性。
 * @fires {{ open: boolean }} omg-toggle - 人打开或关闭内容；横跨阴影根的泡泡。
 * @slot - 内容，在关闭时保留。
 * @part button - 切换按钮。
 * @part heading - 按钮的标签。
 * @part icon - 扩张箭头。
 * @part body - 内容，在闭关时隐藏。
 */
class OmgDisclosure extends OmgElement {
  static observedAttributes = ["heading", "open", "disabled"];
  static delegatesFocus = true;
  static styles = [
    css(`
      :host { display: block; min-width: 0; }
      button {
        display: grid; grid-template-columns: var(--space-2) minmax(0, 1fr); align-items: center; gap: var(--space-2); width: 100%; min-height: 30px;
        padding: var(--space-1) 0; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text);
        font: inherit; font-weight: var(--weight-medium); text-align: start; cursor: pointer;
        transition: background var(--duration-fast);
      }
      button:not(:disabled):hover { background: color-mix(in srgb, var(--color-hover) 60%, transparent); }
      button:disabled { opacity: 0.4; cursor: default; }
      .heading { min-width: 0; overflow-wrap: anywhere; }
      /* Centre the SVG's visible strokes in an 8px track, matching the status dot. */
      .icon { width: 14px; height: 14px; justify-self: center; color: var(--color-text-secondary); transform: rotate(-90deg); transition: transform var(--duration-fast); }
      :host([open]) .icon { transform: rotate(0deg); }
      .body { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; padding-top: var(--space-2); padding-inline-start: var(--space-4); }
    `),
  ];
  static template = `
    <button part="button" type="button" aria-expanded="false" aria-controls="body">
      <svg class="icon" part="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
      <span class="heading" part="heading"></span>
    </button>
    <div id="body" class="body" part="body" hidden><slot></slot></div>`;

  constructor() {
    super();
    this.part("button").addEventListener("click", () => {
      if (this.disabled) return;
      this.open = !this.open;
      this.dispatchEvent(new CustomEvent("omg-toggle", { bubbles: true, composed: true, detail: { open: this.open } }));
    });
  }

  get open() {
    return this.hasAttribute("open");
  }

  set open(value) {
    this.toggleAttribute("open", Boolean(value));
  }

  get disabled() {
    return this.hasAttribute("disabled");
  }

  set disabled(value) {
    this.toggleAttribute("disabled", Boolean(value));
  }

  update() {
    const button = this.part("button");
    const body = this.part("body");
    const active = this.getRootNode().activeElement;
    if (!this.open && !body.hidden && active !== this && this.contains(active)) button.focus();
    text(this.part("heading"), this.getAttribute("heading"));
    button.disabled = this.disabled;
    button.setAttribute("aria-expanded", String(this.open));
    body.hidden = !this.open;
  }
}

/** 命令从互相等待的命令按钮中运行。 */
const running = new Set();
const changes = new EventTarget();
const changed = () => changes.dispatchEvent(new Event("change"));

/**
 * `<omg-command-button command input variant concurrent quiet>`：点击时运行插件的一个命令，通过它的显示的id。 `input` 是 JSON，或者设置 `input` 属性。
 * 当它运行时，按钮繁忙，并显示命令在旁边的进展，其他命令按钮则等待，除非是 `concurrent`。
 * 除非是 `quiet`，否则失败会显示在旁边，并且是它的 `error` 属性，直到下一次运行，因此再次绘制按钮的页面可以传递它。
 * 事件： `omg-command-start` (可撤销，运行前)， `omg-command-result` 与 `detail.result`， `omg-command-error` 与 `detail.error`，可以取消，以显示自己失败。
 * @attr {string} command - 命令的ID在名单。
 * @attr {string} input - 命令的输入，作为 JSON。
 * @attr {boolean} concurrent - 运行时其他命令按钮运行，不会让他们等待。
 * @attr {boolean} quiet - 并没有显示它旁边的失败。
 * @attr {string} error - 最后一跑失败，直到下一跑。
 * @prop {unknown} input - 命令的输入；它取代属性。
 * @method {Promise<unknown>} run - 运行命令，如单击；解决其结果，或 undefined 不运行或失败时运行。
 * @fires {{ command: string; input: unknown }} omg-command-start - 运行前；取消为不运行。
 * @fires {{ command: string; result: unknown }} omg-command-result - 令令果报。
 * @fires {{ command: string; error: string }} omg-command-error - 命令失败；取消以显示失败。
 * @part progress - 命令运行时的进展。
 * @part error - 失败者。
 */
class OmgCommandButton extends OmgButton {
  static observedAttributes = [...OmgButton.observedAttributes, "command", "input", "concurrent", "quiet", "error"];
  static styles = [
    BUTTON,
    css(`
      :host { flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-2); }
      button { width: auto; }
      .progress { color: var(--color-text-secondary); }
      .error { color: var(--color-danger); white-space: pre-wrap; overflow-wrap: anywhere; }
    `),
  ];
  static template = `${OmgButton.template}<span class="progress" part="progress" role="status" hidden></span><span class="error" part="error" role="alert" hidden></span>`;

  #input;
  #running = false;
  #stopProgress;
  #onChange = () => this.update();

  constructor() {
    super();
    // 只有按钮运行命令，而不是它旁边的进度或错误。
    this.part("button").addEventListener("click", () => void this.run());
  }

  get input() {
    if (this.#input !== undefined) return this.#input;
    const value = this.getAttribute("input");
    return value === null ? undefined : JSON.parse(value);
  }

  set input(value) {
    this.#input = value;
  }

  connectedCallback() {
    changes.addEventListener("change", this.#onChange);
    super.connectedCallback();
  }

  disconnectedCallback() {
    changes.removeEventListener("change", this.#onChange);
  }

  blocked() {
    return !this.hasAttribute("concurrent") && !this.#running && [...running].some((button) => button !== this);
  }

  /** 运行命令，如单击；解决其结果，或 undefined 不运行或失败时运行。 */
  async run() {
    const command = this.getAttribute("command");
    if (!command || this.#running || this.disabled || this.busy || this.blocked()) return undefined;
    let input;
    try {
      input = this.input;
    } catch {
      this.#fail(command, new Error(`The input of command button "${command}" isn't JSON`));
      return undefined;
    }
    const start = new CustomEvent("omg-command-start", { bubbles: true, composed: true, cancelable: true, detail: { command, input } });
    if (!this.dispatchEvent(start)) return undefined;
    // 等事发生之前拍的所以一击就不能再跑了。
    this.#running = true;
    if (!this.hasAttribute("concurrent")) running.add(this);
    this.busy = true;
    this.removeAttribute("error");
    changed();
    try {
      const host = await connection;
      this.#stopProgress = host.on("progress", (value) => {
        if (value.command === command) text(this.part("progress"), value.message);
      });
      const result = await host.request("command.run", input === undefined ? { command } : { command, input });
      this.dispatchEvent(new CustomEvent("omg-command-result", { bubbles: true, composed: true, detail: { command, result } }));
      return result;
    } catch (error) {
      this.#fail(command, error instanceof Error ? error : new Error(String(error)));
      return undefined;
    } finally {
      this.#stopProgress?.();
      this.#stopProgress = undefined;
      this.#running = false;
      running.delete(this);
      this.busy = false;
      text(this.part("progress"), "");
      changed();
    }
  }

  update() {
    super.update();
    text(this.part("error"), this.getAttribute("error"));
  }

  /** 报告 `command` 运行失败，不管属性现在怎么说。 */
  #fail(command, error) {
    const event = new CustomEvent("omg-command-error", { bubbles: true, composed: true, cancelable: true, detail: { command, error: error.message } });
    if (this.dispatchEvent(event) && !this.hasAttribute("quiet")) this.setAttribute("error", error.message);
  }
}

define("omg-button", OmgButton);
define("omg-disclosure", OmgDisclosure);
define("omg-command-button", OmgCommandButton);
