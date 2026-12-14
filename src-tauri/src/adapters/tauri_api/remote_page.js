({ url, x, y, action, text }) => {
  if (location.href !== url) return "Page changed. Refresh the preview.";
  const element = document.elementFromPoint(x * innerWidth, y * innerHeight);
  if (action === "up" || action === "down") {
    let region = element;
    while (region && (region.scrollHeight <= region.clientHeight || !/auto|scroll/.test(getComputedStyle(region).overflowY))) {
      region = region.parentElement;
    }
    const height = region ? region.clientHeight : innerHeight;
    (region ?? window).scrollBy(0, height * (action === "up" ? -0.8 : 0.8));
    return "";
  }
  const target = element?.closest("button,a,input,textarea,select,[role=button]") ?? element;
  if (!(target instanceof HTMLElement)) return "Choose an element on the page.";
  const editable = (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement &&
    ["text", "search", "url", "number", "email", "tel", "password"].includes(target.type))) &&
    !target.disabled && !target.readOnly;
  if (action === "click") {
    target.focus({ preventScroll: true });
    target.click();
    if (editable) return target.type === "password" ? "password" : "field";
    return "";
  }
  if (!editable || target !== document.activeElement) return "The field changed. Tap it again.";
  const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(target, text);
  target.dispatchEvent(new Event("input", { bubbles: true }));
  target.dispatchEvent(new Event("change", { bubbles: true }));
  return "";
}
