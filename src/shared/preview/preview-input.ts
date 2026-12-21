// 插件的输入图：标准游戏板的按钮和按键键，用于只读取键盘的游戏。预览的游戏页面桥会投票垫并发送 `KeyboardEvent` s，而页面有焦点，让每根键都模糊，断开和地图走时。

/** 标准映射的按钮，按其索引在 `Gamepad.buttons` 中表示。 */
export const GAMEPAD_BUTTONS = [
  "a", "b", "x", "y",
  "leftBumper", "rightBumper", "leftTrigger", "rightTrigger",
  "back", "start", "leftStick", "rightStick",
  "up", "down", "left", "right", "home",
] as const;
export type GamepadButton = (typeof GAMEPAD_BUTTONS)[number];

export const GAMEPAD_STICKS = ["left", "right"] as const;
export const STICK_DIRECTIONS = ["up", "down", "left", "right"] as const;

/** `KeyboardEvent.code` 值会按下地图。 */
export const KEY_CODE_PATTERN = "^(?:Key[A-Z]|Digit[0-9]|Arrow(?:Up|Down|Left|Right)|Space|Enter|Escape|Tab|Backspace|(?:Shift|Control|Alt)(?:Left|Right)|F(?:[1-9]|1[0-2]))$";

export const DEFAULT_DEAD_ZONE = 0.5;

/** 一张地图，如清单所示。 */
export interface InputMapDefinition {
  buttons?: Partial<Record<GamepadButton, string>>;
  sticks?: Partial<Record<(typeof GAMEPAD_STICKS)[number], Partial<Record<(typeof STICK_DIRECTIONS)[number], string>>>>;
  deadZone?: number;
}

/** 桥运行时的地图：按钮索引，和轴线方向通过死区。 */
export interface GamepadKeyMap {
  buttons: Array<[index: number, code: string]>;
  axes: Array<[axis: number, direction: -1 | 1, code: string]>;
  deadZone: number;
}

export function compileInputMap(map: InputMapDefinition): GamepadKeyMap {
  const buttons = GAMEPAD_BUTTONS.flatMap((button, index): GamepadKeyMap["buttons"] => {
    const code = map.buttons?.[button];
    return code ? [[index, code]] : [];
  });
  const axes: GamepadKeyMap["axes"] = [];
  GAMEPAD_STICKS.forEach((stick, stickIndex) => {
    const directions = map.sticks?.[stick];
    const x = stickIndex * 2;
    if (directions?.left) axes.push([x, -1, directions.left]);
    if (directions?.right) axes.push([x, 1, directions.right]);
    if (directions?.up) axes.push([x + 1, -1, directions.up]);
    if (directions?.down) axes.push([x + 1, 1, directions.down]);
  });
  return { buttons, axes, deadZone: map.deadZone ?? DEFAULT_DEAD_ZONE };
}

const keyCode = (value: unknown) => typeof value === "string" && new RegExp(KEY_CODE_PATTERN).test(value);

/** `value` 是否是地图，桥可以运行，因为它是发送到的。 */
export function isGamepadKeyMap(value: unknown): value is GamepadKeyMap {
  if (!value || typeof value !== "object") return false;
  const map = value as Partial<GamepadKeyMap>;
  return Array.isArray(map.buttons) && map.buttons.length <= GAMEPAD_BUTTONS.length &&
    map.buttons.every((entry) => Array.isArray(entry) && entry.length === 2 && Number.isInteger(entry[0]) && entry[0] >= 0 && entry[0] < GAMEPAD_BUTTONS.length && keyCode(entry[1])) &&
    Array.isArray(map.axes) && map.axes.length <= 8 &&
    map.axes.every((entry) => Array.isArray(entry) && entry.length === 3 && Number.isInteger(entry[0]) && entry[0] >= 0 && entry[0] < 4 && (entry[1] === -1 || entry[1] === 1) && keyCode(entry[2])) &&
    typeof map.deadZone === "number" && map.deadZone >= 0.1 && map.deadZone <= 0.9;
}
