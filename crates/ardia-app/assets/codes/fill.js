const code = CODE;
const usable = (el) => {
  if (el.disabled || el.readOnly || !["text", "tel", "number", "password", ""].includes(el.getAttribute("type") || "")) return false;
  const box = el.getBoundingClientRect();
  return box.width > 8 && box.height > 8 && getComputedStyle(el).visibility !== "hidden";
};
const hints = (el) =>
  [el.name, el.id, el.placeholder, el.getAttribute("aria-label"), ...[...(el.labels || [])].map((label) => label.textContent)].join(" ");
const WANTED =
  /one.?time|\botp|otp\b|verif\w*.{0,12}(code|pin)|(auth\w*|login|log.?in|sign.?in|access|sms|text|digit|confirm\w*).{0,9}code|passcode|\b(2|m)fa\b|two.?factor|c[oó]digo/i;
const OTHER = /zip|postal|promo|coupon|gift|discount|referr|invit|country|area|card|cvv|cvc|captcha/i;
const asksForCode = (el) => {
  const auto = el.getAttribute("autocomplete") || "";
  if (/(^|\s)one-time-code(\s|$)/i.test(auto)) return true;
  return el.type !== "password" && !auto.startsWith("cc-") && WANTED.test(hints(el)) && !OTHER.test(hints(el));
};
const inputs = [...document.querySelectorAll("input")].filter(usable);
const single = inputs.filter((el) => el.maxLength === 1);
const boxes = single.length >= 4 && single.length <= 8 ? single : null;
const field = inputs.find((el) => el.maxLength !== 1 && asksForCode(el));
const put = (el, text) => {
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, text);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: text, inputType: "insertText" }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
};
let answer = field || boxes ? "asks" : "no";
if (code && field) {
  put(field, code);
  answer = "filled";
} else if (code && boxes && boxes.length === code.length) {
  boxes.forEach((el, i) => put(el, code[i]));
  answer = "filled";
}
post("result", JSON.stringify(answer));
