// Answer the SDK's questions. The SDK asks the app through RuntimeNotifier (approve / info / notify / progress);
// with nothing installed, approve() resolves TRUE without asking anyone, and info()/notify() vanish.
// Install once per page, before the first SDK call that may ask (a second install asserts). Plain DOM; MIT.
//
// Behaviour worth keeping if you replace the UI with your framework's:
// - approve(): waits for a click; false on Escape or when the request's abortSignal fires. The same question asked
//   again while open shares the answer (the SDK asks once per capture when several prepare together).
// - info(): resolves AT ONCE (as the default does) so no SDK flow that awaits it starts waiting for a click.
// - "MIDI Blocked": the SDK answers a yes by opening /manuals/permissions, a page of the openDAW studio. Outside the
//   studio, show that one without its approving button.
import { RuntimeNotifier, type RuntimeNotification } from "@opendaw/lib-std";

const WITHOUT_APPROVE = new Set(["MIDI Blocked"]);

export function createDomNotifier(doc: Document): RuntimeNotification.Notifier {
  const stack = doc.createElement("div");
  stack.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:10000;display:flex;flex-direction:column;font:14px system-ui";
  doc.body.append(stack);
  const open = new Map<string, Promise<boolean>>();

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
      if (pending !== undefined) return pending;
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
    info: ({ headline, message, okText }) => {
      const element = bar(headline, message, [[okText ?? "OK", () => element.remove()]]);
      return Promise.resolve();
    },
    notify: ({ message }) => {
      const element = bar(undefined, message, []);
      setTimeout(() => element.remove(), 6000);
    },
    progress: ({ headline }) => ({ set message(_: string) {}, terminate: () => console.debug(`${headline}: done`) }),
  };
}

/** Once per page. Safe under hot reload: the flag lives on window, not in this module. */
export function installRuntimeNotifier(win: Window): void {
  const flags = win as unknown as { __opendawNotifier?: boolean };
  if (flags.__opendawNotifier || RuntimeNotifier.installed) return;
  RuntimeNotifier.install(createDomNotifier(win.document));
  flags.__opendawNotifier = true;
}
