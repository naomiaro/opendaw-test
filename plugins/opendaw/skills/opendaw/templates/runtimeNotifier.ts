// Answer the SDK's questions. The SDK asks the app through RuntimeNotifier (approve / info / notify / progress);
// with nothing installed, approve() resolves TRUE without asking anyone, and info()/notify() vanish.
// Install once per page, before the first SDK call that may ask (a second install asserts). Plain DOM; MIT.
//
// Behaviour worth keeping if you replace the UI with your framework's:
// - approve(): waits for a click; false on Escape or when the request's abortSignal fires. The same question asked
//   again while open shares the answer (the SDK asks once per capture when several prepare together).
// - info(): resolves AT ONCE (as the default does) so no SDK flow that awaits it starts waiting for a click.
// - A notice already on screen is not shown twice: the SDK's own repeat guards clear when info() resolves, so with
//   info() resolving at once only this check keeps a repeated warning from stacking bars.
// - progress(): visible, with its message and percentage kept current, and a Cancel button when the SDK offers one.
// - "MIDI Blocked": the SDK answers a yes by opening /manuals/permissions, a page of the openDAW studio. Outside the
//   studio, show that one without its approving button.
import { RuntimeNotifier, type RuntimeNotification } from "@opendaw/lib-std";

const WITHOUT_APPROVE = new Set(["MIDI Blocked"]);

export function createDomNotifier(doc: Document): RuntimeNotification.Notifier {
  const stack = doc.createElement("div");
  stack.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:10000;display:flex;flex-direction:column;font:14px system-ui";
  (doc.body ?? doc.documentElement).append(stack);
  const open = new Map<string, Promise<boolean>>();
  const showing = new Set<string>();

  const bar = (headline: string | undefined, message: string, buttons: Array<[string, () => void]>): HTMLElement => {
    const element = doc.createElement("div");
    element.setAttribute("role", buttons.length > 0 ? "alertdialog" : "status");
    element.style.cssText = "display:flex;gap:12px;align-items:center;padding:10px 16px;background:#222;color:#eee";
    const text = doc.createElement("span");
    text.style.flex = "1";
    text.textContent = headline ? `${headline}. ${message}` : message;
    element.append(text);
    for (const [label, onClick] of buttons) {
      const button = doc.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", onClick);
      element.append(button);
    }
    stack.append(element);
    return element;
  };

  return {
    approve: ({ headline, message, approveText, cancelText, abortSignal }) => {
      if (abortSignal?.aborted) return Promise.resolve(false);
      const key = `${headline ?? ""}\n${message}`;
      const pending = open.get(key);
      if (pending !== undefined) {
        // share the open question's answer, but honour this caller's own abort
        return new Promise<boolean>((resolve) => {
          pending.then(resolve);
          abortSignal?.addEventListener("abort", () => resolve(false), { once: true });
        });
      }
      const asked = new Promise<boolean>((resolve) => {
        const answer = (value: boolean) => {
          abortSignal?.removeEventListener("abort", onAbort);
          open.delete(key);
          element.remove();
          resolve(value);
        };
        const onAbort = () => answer(false);
        const buttons: Array<[string, () => void]> = WITHOUT_APPROVE.has(headline ?? "")
          ? [[cancelText ?? "Close", () => answer(false)]]
          : [[approveText ?? "OK", () => answer(true)], [cancelText ?? "Cancel", () => answer(false)]];
        const element = bar(headline, message, buttons);
        element.addEventListener("keydown", (event) => { if (event.key === "Escape") answer(false); });
        element.querySelector<HTMLButtonElement>("button:last-of-type")?.focus(); // a stray Enter must not approve
        abortSignal?.addEventListener("abort", onAbort, { once: true });
      });
      open.set(key, asked);
      return asked;
    },
    info: ({ headline, message, okText, abortSignal }) => {
      const key = `${headline ?? ""}\n${message}`;
      if (showing.has(key) || abortSignal?.aborted) return Promise.resolve();
      showing.add(key);
      const close = () => { showing.delete(key); element.remove(); };
      const element = bar(headline, message, [[okText ?? "OK", close]]);
      abortSignal?.addEventListener("abort", close, { once: true });
      return Promise.resolve();
    },
    notify: ({ message }) => {
      if (showing.has(message)) return;
      showing.add(message);
      const element = bar(undefined, message, []);
      setTimeout(() => { showing.delete(message); element.remove(); }, 6000);
    },
    progress: ({ headline, message, progress, cancel }) => {
      let text = message ?? "";
      let percent = "";
      const element = bar(headline, text, cancel === undefined ? [] : [["Cancel", () => cancel()]]);
      const label = element.querySelector("span")!;
      const render = () => { label.textContent = `${headline}. ${text}${percent}`; };
      const subscription = progress?.catchupAndSubscribe(value => {
        percent = ` ${Math.round(value.getValue() * 100)}%`;
        render();
      });
      return {
        set message(value: string) { text = value; render(); },
        terminate: () => { subscription?.terminate(); element.remove(); },
      };
    },
  };
}

/** Once per page. Safe under hot reload: the flag lives on window, not in this module. */
export function installRuntimeNotifier(win: Window): void {
  const flags = win as unknown as { __opendawNotifier?: boolean };
  if (flags.__opendawNotifier || RuntimeNotifier.installed) return;
  RuntimeNotifier.install(createDomNotifier(win.document));
  flags.__opendawNotifier = true;
}
