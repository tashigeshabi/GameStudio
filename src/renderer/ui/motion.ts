/** 如何为人滚动：顺利，除非他们要求自己的系统少运动。 */
export function scrollMotion(): ScrollBehavior {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}
