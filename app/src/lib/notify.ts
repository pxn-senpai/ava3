// Desktop popups. They appear only when the window is in the background and the user allowed them.

/** True when a popup may be shown now. */
export function canPopup(): boolean {
  try {
    return typeof window !== 'undefined' && 'Notification' in window
      && Notification.permission === 'granted' && !document.hasFocus();
  } catch {
    return false;
  }
}

/** Shows a popup. A failure is ignored: a popup is never required for the app to work. */
export function popup(title: string, body: string, tag: string): void {
  try {
    new Notification(title, { body, tag });
  } catch {
    /* the system refused the popup */
  }
}
