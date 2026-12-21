// 表格：一个人填写的内容。每个控件都是应用的原生的，并带有自己的标签、 提示和错误。
import { OmgElement, css, define, text } from "./base.js";
import { Floating, FLOATING } from "./floating.js";

const FIELD = css(`
  :host { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; max-width: 100%; }
  .field { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
  .label { color: var(--color-text-secondary); font-size: var(--text-sm); }
  .hint, .error { margin: 0; font-size: var(--text-sm); overflow-wrap: anywhere; }
  .hint { color: var(--color-text-secondary); }
  .error { color: var(--color-danger); }
  /* Editable inputs may match :focus-visible even after a pointer click.
     Suppress only pointer focus, including a segmented control's label ring. */
  .field.pointer-focus :focus-visible,
  .field.pointer-focus label.choice:has(:focus-visible) { outline: none; }
`);

/** 人所选择的表面。 */
const BOX = css(`
  .box {
    width: 100%; min-width: 0; padding: 0 var(--space-2); border: 0; border-radius: var(--radius-md);
    background: var(--color-stage); color: var(--color-text); font: inherit;
    box-shadow: inset 0 0 0 1px var(--color-border); transition: box-shadow var(--duration-fast);
  }
  .box:not(:disabled):hover { box-shadow: inset 0 0 0 1px var(--color-border-strong); }
  .box[aria-invalid="true"], .box[aria-invalid="true"]:not(:disabled):hover { box-shadow: inset 0 0 0 1px var(--color-danger); }
  .box:disabled { opacity: 0.4; cursor: default; }
  .box::placeholder { color: var(--color-text-tertiary); }
`);

const AFTER_FIELD = `<p class="hint" id="hint" part="hint"></p><p class="error" id="error" part="error"></p>`;

/** 标签下的本地控制，然后是提示或错误。 */
const field = (control) => `<label class="field" part="field"><span class="label" part="label"></span>${control}</label>${AFTER_FIELD}`;

/**
 * 控制所有形态。
 * @attr {string} label - 以显其身。
 * @attr {string} hint - 其下有一条线；错误就取代它。
 * @attr {string} error - 其值何为。
 * @attr {boolean} disabled - 不可改过。
 * @attr {string} aria-label - 其名，无标签。
 * @fires change - 那个人改变了它。
 * @fires input - 这个人正在改变它。
 * @part field - 周围的标签。
 * @part label - 标签的文本。
 * @part hint - 提示；当空或有错误时隐藏。
 * @part error - 错误；空时隐藏。
 */
class OmgField extends OmgElement {
  static observedAttributes = ["label", "hint", "error", "disabled", "aria-label"];
  static delegatesFocus = true;
  /** 也就是本地的控制。 */
  static control = "";
  // 可搜索选项仅在选择一个选项时才会发出值事件。
  static nativeValueEvents = true;

  constructor() {
    super();
    const field = this.part("field");
    this.shadowRoot.addEventListener("pointerdown", () => field.classList.add("pointer-focus"), true);
    this.shadowRoot.addEventListener("keydown", (event) => {
      if (["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) field.classList.remove("pointer-focus");
    }, true);
    this.shadowRoot.addEventListener("focusout", () => queueMicrotask(() => {
      if (!this.shadowRoot.activeElement) field.classList.remove("pointer-focus");
    }));
    // `input` 自己跨越阴影边界； `change` 并不如此。 `input` 点火时会选择一个盒子、 收音机或选项，因此选择被记录下来：在一个页面中，当听到 `input` 的提示时，切勿放回以前的提示。
    if (this.constructor.nativeValueEvents) {
      this.control.addEventListener("input", () => this.commit());
      this.control.addEventListener("change", () => {
        this.commit();
        this.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
  }

  get control() {
    return this.part(/** @type {typeof OmgField} */ (this.constructor).control);
  }

  /** 记录这个人选择的，在网页听到之前。 */
  commit() {}

  update() {
    const control = this.control;
    text(this.part("label"), this.getAttribute("label"));
    const name = this.getAttribute("aria-label");
    if (name) control.setAttribute("aria-label", name);
    else control.removeAttribute("aria-label");
    control.disabled = this.hasAttribute("disabled");
    const error = this.getAttribute("error");
    const hint = error ? null : this.getAttribute("hint");
    text(this.part("error"), error);
    text(this.part("hint"), hint);
    if (error) control.setAttribute("aria-invalid", "true");
    else control.removeAttribute("aria-invalid");
    if (error || hint) control.setAttribute("aria-describedby", error ? "error" : "hint");
    else control.removeAttribute("aria-describedby");
  }
}

/**
 * 输入的字段有多长啊。
 * @attr {string} value - 它的文本；设置它取代所打的字。
 * @attr {string} placeholder - 空时显示。
 * @attr {boolean} readonly - 能够读取和复制，不能更改。
 * @prop {string} value - 其文义。
 */
class OmgTextField extends OmgField {
  static observedAttributes = [...OmgField.observedAttributes, "value", "placeholder", "readonly"];
  static styles = [
    FIELD,
    BOX,
    // 护身符上写着打字的去向，然而球场却得到了焦点。
    css(`.box:focus-visible { outline: none; }`),
  ];

  get value() {
    return this.control.value;
  }

  set value(value) {
    this.control.value = String(value ?? "");
  }

  attributeChangedCallback(name, previous, value) {
    // 仅此位置：出现错误时不能将文本从打字前放回。
    if (name === "value") this.control.value = value ?? "";
    super.attributeChangedCallback(name, previous, value);
  }

  update() {
    super.update();
    const control = this.control;
    control.placeholder = this.getAttribute("placeholder") ?? "";
    control.readOnly = this.hasAttribute("readonly");
  }
}

/**
 * `<omg-input label value type placeholder hint error>`：一行文字。
 * @attr {"text" | "search" | "password" | "number" | "email" | "url"} type - 它持有的；默认的文本。
 * @attr {number} min - 类型最小=数；本地验证不夹击键入文本。
 * @attr {number} max - 类型数的上限。
 * @attr {number | "any"} step - 数值递增；本地默认值为 1。
 * @method {boolean} checkValidity - 本地输入是否满足了它的制约。
 * @part input - 本土输入。
 */
class OmgInput extends OmgTextField {
  static observedAttributes = [...OmgTextField.observedAttributes, "type", "min", "max", "step"];
  static control = "input";
  static styles = [...OmgTextField.styles, css(`input { height: 32px; }`)];
  static template = field(`<input class="box" part="input" />`);

  update() {
    super.update();
    this.control.type = this.getAttribute("type") ?? "text";
    for (const name of ["min", "max", "step"]) {
      const value = this.getAttribute(name);
      if (value === null) this.control.removeAttribute(name);
      else this.control.setAttribute(name, value);
    }
  }

  checkValidity() { return this.control.checkValidity(); }
}

/**
 * `<omg-textarea label value rows placeholder hint error>`：数行文字。
 * @attr {number} rows - 它显示多少行；默认3行。
 * @part textarea - 原生文字区。
 */
class OmgTextarea extends OmgTextField {
  static observedAttributes = [...OmgTextField.observedAttributes, "rows"];
  static control = "textarea";
  static styles = [...OmgTextField.styles, css(`textarea.box { display: block; padding-block: var(--space-2); line-height: 1.5; resize: vertical; }`)];
  static template = field(`<textarea class="box" part="textarea"></textarea>`);

  update() {
    super.update();
    this.control.rows = Number(this.getAttribute("rows")) || 3;
  }
}

/**
 * 开关控制器真够厉害的。
 * @attr {boolean} checked - 开着呢。
 * @prop {boolean} checked - 开着呢。
 */
class OmgToggle extends OmgField {
  static observedAttributes = [...OmgField.observedAttributes, "checked"];
  static styles = [
    FIELD,
    css(`
      .field { flex-direction: row; align-items: center; gap: var(--space-2); cursor: pointer; }
      :host([disabled]) .field { cursor: default; }
      .label { color: var(--color-text); font-size: inherit; }
      input { flex: none; appearance: none; margin: 0; cursor: inherit; }
      input:disabled { opacity: 0.4; }
    `),
  ];

  get checked() {
    return this.control.checked;
  }

  set checked(value) {
    this.toggleAttribute("checked", Boolean(value));
  }

  commit() {
    this.toggleAttribute("checked", this.control.checked);
  }

  update() {
    super.update();
    this.control.checked = this.hasAttribute("checked");
  }
}

/**
 * `<omg-switch label checked hint>`：一次打开或关闭一个设置，其标签在行首，开关在端。
 * @cssprop --omg-accent - 插件的品牌颜色，打开时用于开关。
 * @cssprop --omg-on-accent - 拇指的颜色。
 * @part switch - 本地复选框。
 */
class OmgSwitch extends OmgToggle {
  static control = "switch";
  static styles = [
    ...OmgToggle.styles,
    css(`
      .field { justify-content: space-between; }
      input {
        position: relative; width: 34px; height: 20px; border-radius: var(--radius-pill);
        background: var(--color-text-tertiary); transition: background var(--duration-fast);
      }
      input::before {
        content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
        background: var(--color-control-thumb); box-shadow: 0 1px 2px rgb(0 0 0 / 30%);
        transition: transform var(--duration-base) var(--ease-out);
      }
      input:checked { background: var(--omg-accent, var(--color-accent)); }
      input:checked::before { background: var(--omg-on-accent, var(--color-on-accent)); transform: translateX(14px); }
    `),
  ];
  static template = field(`<input type="checkbox" role="switch" part="switch" />`);
}

/**
 * `<omg-checkbox label checked hint>`：选择随表的其余部分生效，在标注前先用框。
 * @cssprop --omg-accent - 插件的品牌颜色，用于选中时的框。
 * @cssprop --omg-on-accent - 支票的颜色。
 * @part checkbox - 本地复选框。
 */
class OmgCheckbox extends OmgToggle {
  static control = "checkbox";
  static styles = [
    ...OmgToggle.styles,
    css(`
      .field { flex-direction: row-reverse; justify-content: flex-end; }
      .hint, .error { padding-left: calc(16px + var(--space-2)); }
      input {
        display: grid; place-items: center; width: 16px; height: 16px; border-radius: 4px;
        background: var(--color-stage); box-shadow: inset 0 0 0 1px var(--color-border-strong);
        transition: background var(--duration-fast);
      }
      input[aria-invalid="true"] { box-shadow: inset 0 0 0 1px var(--color-danger); }
      input:checked { background: var(--omg-accent, var(--color-accent)); box-shadow: none; }
      input:checked::before {
        content: ""; width: 4px; height: 8px; margin-top: -2px; rotate: 45deg;
        border: solid var(--omg-on-accent, var(--color-on-accent)); border-width: 0 1.5px 1.5px 0;
      }
    `),
  ];
  static template = field(`<input type="checkbox" part="checkbox" />`);
}

/**
 * `<option>` 儿童中选择的是什么。 `value` 属性选择，并设置一个选项；没有一个选项，则选择标记为 `selected` 的选项。
 * @attr {string} value - 所选选项的值。
 * @prop {string} value - 所选选项的值。
 */
class OmgChoice extends OmgField {
  static observedAttributes = [...OmgField.observedAttributes, "value"];

  // 选项添加，删除或更改；主机自己的属性不是选项。
  #observer = new MutationObserver((records) => {
    if (records.some((record) => record.type !== "attributes" || record.target !== this)) this.#read();
  });

  connectedCallback() {
    this.#observer.observe(this, { childList: true, subtree: true, attributes: true, characterData: true });
    this.#read();
    super.connectedCallback();
  }

  disconnectedCallback() {
    this.#observer.disconnect();
  }

  /** 要显示的值：属性的，或者标记 `selected` 的选项。剖析器可以每次添加一个选项。 */
  #read() {
    const sources = [...this.querySelectorAll("option")];
    this.drawOptions(sources, this.getAttribute("value") ?? sources.find((source) => source.hasAttribute("selected"))?.value);
  }

  /** 复制页面选项到控件中。 */
  drawOptions(_sources, _chosen) {}
}

/**
 * `<omg-select label value hint error disabled>` 与 `<option>` 孩子：应用的下架，其列表留在面板和卷轴内。
 * @part select - 本地人选。
 */
class OmgSelect extends OmgChoice {
  static control = "select";
  static styles = [
    FIELD,
    BOX,
    css(`
      :host { display: inline-flex; min-width: 0; }
      /* Still a native select, so the browser keeps its keyboard, its form and its
         screen reader behaviour; a browser without base-select draws its own list. */
      select, ::picker(select) { appearance: base-select; }
      select { height: 32px; display: flex; align-items: center; gap: var(--space-2); cursor: pointer; }
      select::picker-icon {
        content: ""; width: 6px; height: 6px; margin: -3px 2px 0 auto; rotate: 45deg;
        border: solid var(--color-text-tertiary); border-width: 0 1.5px 1.5px 0; transition: none;
      }
      ::picker(select) {
        margin-block: var(--space-1); padding: var(--space-1); border: 0; border-radius: var(--radius-lg);
        /* The browser opens it on the side with more room and limits it to that room. */
        overflow: auto;
        background: var(--color-surface-raised); color: var(--color-text); box-shadow: var(--shadow-float);
      }
      option {
        display: flex; align-items: center; justify-content: space-between; gap: var(--space-3);
        min-height: 28px; padding: var(--space-1) var(--space-2); border-radius: var(--radius-md); cursor: pointer;
      }
      option:not(:disabled):hover, option:focus-visible { outline: none; background: var(--color-hover); }
      option:disabled { color: var(--color-text-tertiary); cursor: default; }
      option::checkmark { order: 1; color: var(--color-text-secondary); }
    `),
  ];
  static template = field(`<select class="box" part="select"></select>`);

  get value() {
    return this.control.value;
  }

  set value(value) {
    this.setAttribute("value", String(value ?? ""));
  }

  commit() {
    this.setAttribute("value", this.control.value);
  }

  drawOptions(sources, chosen) {
    const select = this.control;
    select.replaceChildren(
      ...sources.map((source) => {
        const option = document.createElement("option");
        option.value = source.value;
        option.textContent = source.textContent;
        option.disabled = source.disabled;
        return option;
      }),
    );
    if (chosen !== undefined) select.value = chosen;
  }

  update() {
    super.update();
    // 作为本地选择：一个没有选项的值没有留下任何选择。
    const value = this.getAttribute("value");
    if (value !== null && this.control.value !== value) this.control.value = value;
  }
}

/** 共享本地无线电选择，残疾状态和焦点保留。 */
class OmgRadioChoice extends OmgChoice {
  optionContent(source) {
    const name = document.createElement("span");
    name.textContent = source.textContent;
    return name;
  }

  #radios() {
    return [.../** @type {NodeListOf<HTMLInputElement>} */ (this.control.querySelectorAll("input"))];
  }

  get value() {
    return this.#radios().find((radio) => radio.checked)?.value ?? "";
  }

  set value(value) {
    this.setAttribute("value", String(value ?? ""));
  }

  commit() {
    this.setAttribute("value", this.value);
  }

  drawOptions(sources, chosen) {
    // 无线电再次被抽取，所以一个有焦点的无线电把它交给它的继任者。
    const focused = /** @type {HTMLInputElement | null} */ (this.shadowRoot?.activeElement ?? null);
    const had = focused?.type === "radio" ? focused.value : undefined;
    this.control.replaceChildren(
      ...sources.map((source) => {
        const label = document.createElement("label");
        label.className = "choice";
        label.setAttribute("part", this.constructor.optionPart);
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "segments";
        radio.value = source.value;
        radio.checked = source.value === chosen;
        radio.dataset.disabled = source.disabled ? "true" : "";
        label.append(radio, this.optionContent(source));
        return label;
      }),
    );
    this.#mark();
    if (had !== undefined) {
      const radios = this.#radios().filter((radio) => !radio.disabled);
      (radios.find((radio) => radio.value === had) ?? radios.find((radio) => radio.checked) ?? radios[0])?.focus();
    }
  }

  #mark() {
    const value = this.getAttribute("value");
    for (const radio of this.#radios()) {
      radio.disabled = this.hasAttribute("disabled") || radio.dataset.disabled === "true";
      if (value !== null) radio.checked = radio.value === value;
    }
  }

  update() {
    super.update();
    const control = this.control;
    if (this.getAttribute("label")) control.setAttribute("aria-labelledby", "label");
    else control.removeAttribute("aria-labelledby");
    this.#mark();
  }
}

/**
 * `<omg-segmented label value hint error disabled>` 与 `<option>` 孩子：几个选择并排，全部在视野中，箭键在他们之间移动。
 * @part segments - 选择的一行。
 * @part segment - 一个选择。
 */
class OmgSegmented extends OmgRadioChoice {
  static optionPart = "segment";
  static control = "segments";
  static styles = [
    FIELD,
    css(`
      :host { align-items: flex-start; }
      .segments { display: inline-flex; max-width: 100%; overflow-x: auto; scrollbar-width: none; gap: 2px; padding: 3px; border-radius: var(--radius-md); background: var(--color-hover); }
      label.choice {
        position: relative; display: inline-flex; align-items: center; height: 26px; padding: 0 10px; border-radius: var(--radius-sm);
        color: var(--color-text-secondary); white-space: nowrap; cursor: pointer; transition: background var(--duration-fast), color var(--duration-fast);
      }
      label.choice:hover { color: var(--color-text); }
      label.choice:has(:checked) { background: var(--color-surface-raised); box-shadow: var(--shadow-hairline); color: var(--color-text); font-weight: var(--weight-medium); }
      label.choice:has(:focus-visible) { outline: 2px solid var(--color-focus); outline-offset: -2px; }
      label.choice:has(:disabled) { opacity: 0.4; cursor: default; }
      input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: inherit; }
    `),
  ];
  static template = `<div class="field" part="field"><span class="label" id="label" part="label"></span><div class="segments" part="segments" role="radiogroup"></div></div>${AFTER_FIELD}`;

}

/**
 * `<omg-radio-group label value>` 与 `<option>` 孩子：可见选择，可选由每个选项的 `data-description` 来解释。土著箭头和空间选择；单独的组保留独立的选择。
 * @part options - 广电集团。
 * @part option - 一个标签选择。
 */
class OmgRadioGroup extends OmgRadioChoice {
  static control = "options";
  static optionPart = "option";
  static styles = [FIELD, css(`
    .options { display: flex; flex-direction: column; gap: var(--space-2); }
    .choice { display: flex; align-items: flex-start; gap: var(--space-2); cursor: pointer; }
    .choice:has(:disabled) { color: var(--color-text-tertiary); cursor: default; }
    input { flex: none; appearance: none; width: 16px; height: 16px; margin: 1px 0 0; border-radius: 50%; background: var(--color-stage); box-shadow: inset 0 0 0 1px var(--color-border-strong); cursor: inherit; }
    input:checked { box-shadow: inset 0 0 0 5px var(--omg-accent, var(--color-accent)); }
    input:disabled { opacity: 0.4; }
    .text { display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
    small { color: var(--color-text-tertiary); font-size: var(--text-sm); line-height: 1.45; }
  `)];
  static template = `<div class="field" part="field"><span class="label" id="label" part="label"></span><div class="options" part="options" role="radiogroup"></div></div>${AFTER_FIELD}`;

  optionContent(source) {
    const content = document.createElement("span");
    content.className = "text";
    content.append(super.optionContent(source));
    if (source.dataset.description) {
      const description = document.createElement("small");
      description.textContent = source.dataset.description;
      content.append(description);
    }
    return content;
  }
}

/**
 * `<omg-slider label min max step value>`：带数字读出的本地区域。浏览器将值限制并按级排序。调整时输入火；执行时更改火。程序更改是静态的。
 * @attr {number} min - 范围开始；默认为 0。
 * @attr {number} max - 范围结束；默认为 100。
 * @attr {number | "any"} step - 增量；默认为 1。
 * @attr {number} value - 当前值；默认为本地范围的中点。
 * @prop {number} value - 当前边框数值。
 * @part input - 原生范围控制。
 * @part output - 当前数字值。
 */
class OmgSlider extends OmgField {
  static observedAttributes = [...OmgField.observedAttributes, "min", "max", "step", "value"];
  static control = "input";
  static styles = [FIELD, css(`
    .slider { display: flex; align-items: center; gap: var(--space-3); min-height: 28px; }
    input { flex: 1; min-width: 0; height: 4px; margin: 0; border-radius: 2px; appearance: none; cursor: pointer; background: linear-gradient(to right, var(--omg-accent, var(--color-accent)) var(--fill), var(--color-border-strong) var(--fill)); }
    input::-webkit-slider-thumb { width: 14px; height: 14px; border-radius: 50%; background: var(--omg-accent, var(--color-accent)); box-shadow: 0 0 0 3px var(--color-surface); appearance: none; }
    input::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 50%; background: var(--omg-accent, var(--color-accent)); box-shadow: 0 0 0 3px var(--color-surface); }
    input:disabled { cursor: default; opacity: 0.4; }
    output { min-width: 36px; color: var(--color-text-secondary); font-family: var(--font-mono); font-size: var(--text-sm); text-align: right; }
  `)];
  static template = field(`<span class="slider"><input type="range" id="range" part="input"><output for="range" part="output" aria-hidden="true"></output></span>`);

  get value() { return Number(this.control.value); }
  set value(value) { this.setAttribute("value", String(value)); }
  commit() { this.setAttribute("value", this.control.value); }

  update() {
    super.update();
    const input = this.control;
    input.min = this.getAttribute("min") ?? "0";
    input.max = this.getAttribute("max") ?? "100";
    input.step = this.getAttribute("step") ?? "1";
    input.value = this.getAttribute("value") ?? "";
    const min = Number.isFinite(Number(input.min)) ? Number(input.min) : 0;
    const max = input.max.trim() && Number.isFinite(Number(input.max)) ? Number(input.max) : 100;
    const percent = max > min ? Math.max(0, Math.min(100, (this.value - min) / (max - min) * 100)) : 0;
    input.style.setProperty("--fill", `${percent}%`);
    this.part("output").textContent = input.value;
  }
}


/**
 * `<omg-combobox label value>` 与 `<option>` 子：可搜索的选择。查询文本在选中一个启用的选项之前绝不更改承诺值。关闭会丢弃查询。选项可以同步替换；当调用者远程过滤时设置 `manual-filter`。
 * @attr {string} placeholder - 文本显示时没有选择。
 * @attr {boolean} loading - 显示加载标签；禁用选择 stale 选项。
 * @attr {boolean} manual-filter - 呼叫者使用 omg- query 过滤选项。
 * @attr {string} empty-label - 空列表消息；默认为无结果。
 * @attr {string} loading-label - 正在加载消息；默认加载..。
 * @readonly {string} query - 尚未提交的搜索文本。
 * @fires {{ query: string }} omg-query - 搜索文本已更改，或打开一个手工过滤列表；呼叫者拥有获取和 stale- results 保护。
 * @part input - Combobox输入，带有主动的子孙键盘导航。
 * @part panel - 浮列表表面。
 * @part options - 列表框。
 * @part status - 正在加载或空消息。
 */
class OmgCombobox extends OmgChoice {
  static nativeValueEvents = false;
  static observedAttributes = [...OmgChoice.observedAttributes, "placeholder", "loading", "manual-filter", "empty-label", "loading-label"];
  static control = "input";
  static styles = [FIELD, BOX, FLOATING, css(`
    .input-wrap { position: relative; }
    input { height: 32px; padding-inline-end: 28px !important; }
    .caret { position: absolute; right: 11px; top: 12px; width: 6px; height: 6px; rotate: 45deg; border: solid var(--color-text-tertiary); border-width: 0 1.5px 1.5px 0; pointer-events: none; }
    .option { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); min-height: 30px; padding: 5px var(--space-2); border-radius: var(--radius-sm); cursor: pointer; overflow-wrap: anywhere; }
    .option.active { background: var(--color-hover); }
    .option[aria-disabled="true"] { color: var(--color-text-tertiary); cursor: default; }
    .status { padding: var(--space-2); color: var(--color-text-tertiary); font-size: var(--text-sm); }
  `)];
  static template = field(`<span class="input-wrap"><input class="box" part="input" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="options" autocomplete="off"><span class="caret" aria-hidden="true"></span></span>`) + `<div class="floating" part="panel" popover="manual" hidden><div id="options" part="options" role="listbox"></div><div class="status" part="status" role="status" hidden></div></div>`;
  #sources = [];
  #filtered = [];
  #chosenLabel;
  #query = "";
  #open = false;
  #active = -1;

  constructor() {
    super();
    this.floating = new Floating(this, this.control, this.part("panel"), () => this.#close());
    this.floating.matchWidth = true;
    this.control.addEventListener("focus", () => this.#show());
    this.control.addEventListener("click", () => this.#show());
    this.control.addEventListener("input", (event) => {
      // 实地基地不进行搜索；只有选定的选项会输入。
      event.stopPropagation();
      this.#query = this.control.value;
      this.#active = -1;
      this.#show();
      this.dispatchEvent(new CustomEvent("omg-query", { bubbles: true, composed: true, detail: { query: this.#query } }));
    });
    this.control.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Tab") { this.#close(); return; }
      if (event.key === "Enter" && this.#open) { event.preventDefault(); this.#pick(this.#active); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      if (!this.#open && ["Home", "End"].includes(event.key)) return;
      event.preventDefault();
      this.#show();
      const enabled = this.#filtered.map((item, index) => item.disabled ? -1 : index).filter((index) => index !== -1);
      const current = enabled.indexOf(this.#active);
      this.#active = event.key === "Home" ? enabled[0] : event.key === "End" ? enabled.at(-1) : enabled[(current + (event.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length] ?? -1;
      this.#mark();
      this.part("options").children[this.#active]?.scrollIntoView({ block: "nearest" });
    });
    // 鼠标选择保持输入焦点，所以活动后裔仍然具有权威。
    this.part("panel").addEventListener("mousedown", (event) => event.preventDefault());
  }

  get value() { return this.getAttribute("value") ?? this.#sources.find((item) => item.selected)?.value ?? ""; }
  set value(value) { this.setAttribute("value", String(value ?? "")); }
  get query() { return this.#query; }

  drawOptions(sources) { this.#sources = sources; this.#draw(); this.#display(); }
  #display() {
    const selected = this.#sources.find((item) => item.value === this.value);
    if (selected) this.#chosenLabel = { value: selected.value, label: selected.textContent };
    if (!this.#open) this.control.value = this.#chosenLabel?.value === this.value ? this.#chosenLabel.label : this.value;
  }
  #show() {
    if (this.hasAttribute("disabled")) return;
    const opening = !this.#open;
    if (opening) { this.#open = true; this.control.value = this.#query; }
    this.control.setAttribute("aria-expanded", "true");
    this.#draw();
    this.floating.show();
    if (opening && this.hasAttribute("manual-filter")) this.dispatchEvent(new CustomEvent("omg-query", { bubbles: true, composed: true, detail: { query: this.#query } }));
  }
  #close() {
    this.#open = false;
    this.#query = "";
    this.#active = -1;
    this.control.setAttribute("aria-expanded", "false");
    this.control.removeAttribute("aria-activedescendant");
    this.floating.hide();
    this.#display();
  }
  #pick(index) {
    const option = this.#filtered[index];
    if (!option || option.disabled || this.hasAttribute("disabled") || this.hasAttribute("loading")) return;
    this.value = option.value;
    this.#close();
    this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }
  #draw() {
    const oldValue = this.#filtered[this.#active]?.value;
    const needle = this.#query.trim().toLowerCase();
    this.#filtered = this.hasAttribute("loading") ? [] : this.#sources.filter((item) => this.hasAttribute("manual-filter") || `${item.textContent} ${item.value} ${item.getAttribute("data-keywords") || ""}`.toLowerCase().includes(needle));
    this.#active = this.#filtered.findIndex((item) => item.value === oldValue && !item.disabled);
    this.part("options").replaceChildren(...this.#filtered.map((item, index) => {
      const option = document.createElement("div");
      option.id = `option-${index}`;
      option.className = "option";
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(item.value === this.value));
      option.setAttribute("aria-disabled", String(item.disabled));
      const label = document.createElement("span");
      label.textContent = item.textContent;
      option.append(label);
      if (item.value === this.value) { const check = document.createElement("span"); check.textContent = "✓"; check.setAttribute("aria-hidden", "true"); option.append(check); }
      option.addEventListener("click", () => this.#pick(index));
      option.addEventListener("pointermove", () => { if (!item.disabled) { this.#active = index; this.#mark(); } });
      return option;
    }));
    this.part("options").setAttribute("aria-label", this.getAttribute("label") || this.getAttribute("aria-label") || "");
    this.part("options").setAttribute("aria-busy", String(this.hasAttribute("loading")));
    text(this.part("status"), this.hasAttribute("loading") ? this.getAttribute("loading-label") || "Loading…" : !this.#filtered.length ? this.getAttribute("empty-label") || "No results" : "");
    this.#mark();
    if (this.#open) this.floating.position();
  }
  #mark() {
    [...this.part("options").children].forEach((option, index) => option.classList.toggle("active", index === this.#active));
    if (this.#open && this.#active >= 0) this.control.setAttribute("aria-activedescendant", `option-${this.#active}`);
    else this.control.removeAttribute("aria-activedescendant");
  }
  disconnectedCallback() { super.disconnectedCallback(); this.#close(); }
  update() {
    super.update();
    this.control.placeholder = this.getAttribute("placeholder") || "";
    if (this.hasAttribute("disabled")) this.#close();
    this.#draw();
    this.#display();
  }
}

/**
 * `<omg-file-picker label accept multiple>`：选择本地文件或将其丢弃。选择会停留在本地；呼叫者拥有验证、 持久性和上传功能。接受检查 filenames/MIME 提示，绝不保留文件内容。无效的投放会保留先前的选择。取消本地选择者也会保留它。
 * @attr {string} accept - 逗号分隔的扩展或 MIME 类型，包括图像/*。
 * @attr {boolean} multiple - 允许多个文件。
 * @attr {string} choose-label - Picker 动作；默认选择文件。
 * @attr {string} drop-label - 丢弃提示；默认或丢弃文件到这里。
 * @attr {string} clear-label - 清除动作；默认为清除。
 * @attr {string} rejected-label - 拒绝反馈；默认检查文件类型和文件数量。
 * @readonly {File[]} files - 当前选中的本地文件的副本。
 * @method {void} clear - 静默清除选择；用户清除释放变化。
 * @fires {{ files: File[], reason: "accept" | "multiple" }} omg-reject - 拒绝选择；保留先前的文件。
 * @part input - 原始文件输入。
 * @part dropzone - 可点击的降水表面。
 * @part files - 选中的文件名。
 * @part clear - 解开按钮。
 */
class OmgFilePicker extends OmgField {
  static observedAttributes = [...OmgField.observedAttributes, "accept", "multiple", "choose-label", "drop-label", "clear-label", "rejected-label"];
  static control = "input";
  static nativeValueEvents = false;
  static styles = [FIELD, css(`
    .dropzone { position: relative; display: flex; flex-direction: column; align-items: center; gap: var(--space-1); padding: var(--space-4); border: 1px dashed var(--color-border-strong); border-radius: var(--radius-lg); cursor: pointer; text-align: center; }
    .dropzone:hover, .dropzone.dragging { background: var(--color-hover); }
    .dropzone:has(:focus-visible) { outline: 2px solid var(--color-focus); outline-offset: 2px; }
    .field.pointer-focus .dropzone:has(:focus-visible) { outline: none; }
    input { position: absolute; width: 1px; height: 1px; opacity: 0; }
    .choose { font-weight: var(--weight-medium); }
    .drop { color: var(--color-text-tertiary); font-size: var(--text-sm); }
    :host([disabled]) .dropzone { opacity: 0.4; cursor: default; background: transparent; }
    .selection { display: flex; align-items: flex-start; gap: var(--space-2); }
    ul { flex: 1; min-width: 0; margin: 0; padding: 0; list-style: none; font-size: var(--text-sm); overflow-wrap: anywhere; }
    button { border: 0; border-radius: var(--radius-md); padding: 3px var(--space-2); background: transparent; color: var(--color-text-secondary); font: inherit; font-size: var(--text-sm); cursor: pointer; }
    button:hover { background: var(--color-hover); color: var(--color-text); }
    button:disabled { opacity: 0.4; cursor: default; }
  `)];
  static template = `<div class="field" part="field"><span class="label" id="label" part="label"></span><label class="dropzone" part="dropzone"><input type="file" part="input"><span class="choose"></span><span class="drop"></span></label><div class="selection" hidden><ul part="files"></ul><button type="button" part="clear"></button></div></div>${AFTER_FIELD}`;
  #files = [];
  #rejected = false;
  #dragDepth = 0;

  constructor() {
    super();
    this.control.addEventListener("change", (event) => {
      event.stopPropagation();
      this.#choose([...this.control.files]);
      this.control.value = ""; // 重新选择同一文件仍然报告有变化。
    });
    this.control.addEventListener("input", (event) => event.stopPropagation());
    this.part("clear").addEventListener("click", () => {
      if (this.hasAttribute("disabled")) return;
      this.clear();
      this.control.focus();
      this.#changed();
    });
    const zone = this.part("dropzone");
    zone.addEventListener("dragenter", (event) => {
      if (!event.dataTransfer?.types.includes("Files") || this.hasAttribute("disabled")) return;
      event.preventDefault();
      this.#dragDepth++;
      zone.classList.add("dragging");
    });
    zone.addEventListener("dragover", (event) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = this.hasAttribute("disabled") ? "none" : "copy";
    });
    zone.addEventListener("dragleave", () => {
      this.#dragDepth = Math.max(0, this.#dragDepth - 1);
      if (!this.#dragDepth) zone.classList.remove("dragging");
    });
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      this.#dragDepth = 0;
      zone.classList.remove("dragging");
      if (event.dataTransfer) this.#choose([...event.dataTransfer.files]);
    });
  }

  get files() { return [...this.#files]; }
  clear() { this.#files = []; this.#rejected = false; this.control.value = ""; this.update(); }
  #changed() {
    this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }
  #choose(files) {
    if (!files.length || this.hasAttribute("disabled")) return;
    const types = (this.getAttribute("accept") || "").toLowerCase().split(",").map((type) => type.trim()).filter(Boolean);
    const accepts = (file) => !types.length || types.some((type) => type.startsWith(".") ? file.name.toLowerCase().endsWith(type) : type.endsWith("/*") ? file.type.toLowerCase().startsWith(type.slice(0, -1)) : file.type.toLowerCase() === type);
    const reason = !this.hasAttribute("multiple") && files.length > 1 ? "multiple" : files.some((file) => !accepts(file)) ? "accept" : null;
    this.#rejected = Boolean(reason);
    if (reason) {
      this.update();
      this.dispatchEvent(new CustomEvent("omg-reject", { bubbles: true, composed: true, detail: { files, reason } }));
      return;
    }
    this.#files = files;
    this.update();
    this.#changed();
  }
  disconnectedCallback() { this.#dragDepth = 0; this.part("dropzone").classList.remove("dragging"); }
  update() {
    super.update();
    this.control.accept = this.getAttribute("accept") || "";
    this.control.multiple = this.hasAttribute("multiple");
    if (this.getAttribute("label")) this.control.setAttribute("aria-labelledby", "label");
    else this.control.removeAttribute("aria-labelledby");
    text(this.shadowRoot.querySelector(".choose"), this.getAttribute("choose-label") || "Choose files");
    text(this.shadowRoot.querySelector(".drop"), this.getAttribute("drop-label") || "or drop files here");
    text(this.part("clear"), this.getAttribute("clear-label") || "Clear");
    this.part("clear").disabled = this.hasAttribute("disabled");
    this.shadowRoot.querySelector(".selection").hidden = !this.#files.length;
    this.part("files").replaceChildren(...this.#files.map((file) => {
      const name = document.createElement("li");
      name.textContent = file.name;
      return name;
    }));
    if (this.#rejected && !this.getAttribute("error")) {
      text(this.part("hint"), "");
      text(this.part("error"), this.getAttribute("rejected-label") || "Check the file type and number of files.");
      this.control.setAttribute("aria-invalid", "true");
      this.control.setAttribute("aria-describedby", "error");
    }
    if (this.hasAttribute("disabled")) { this.#dragDepth = 0; this.part("dropzone").classList.remove("dragging"); }
  }
}

define("omg-file-picker", OmgFilePicker);
define("omg-slider", OmgSlider);
define("omg-radio-group", OmgRadioGroup);
define("omg-combobox", OmgCombobox);
define("omg-input", OmgInput);
define("omg-textarea", OmgTextarea);
define("omg-switch", OmgSwitch);
define("omg-checkbox", OmgCheckbox);
define("omg-select", OmgSelect);
define("omg-segmented", OmgSegmented);
