import "@ui-sdk/web/toast";
import { createToaster } from "@ui-sdk/web";

export interface ToastAction {
  label: string;
  onAction: () => void;
}

export interface ToastOptions {
  description?: string;
  action?: ToastAction;
  duration?: number;
}

export interface AppToast {
  success(title: string, options?: ToastOptions): void;
  info(title: string, options?: ToastOptions): void;
  error(title: string, options?: ToastOptions): void;
  dispose(): void;
}

type ToastRegionElement = HTMLElement & {
  toaster?: unknown;
};

export function initAppToast(doc: Document): AppToast {
  const toaster = createToaster();
  const region = doc.getElementById("app-toast-region") as ToastRegionElement | null;
  if (region) {
    region.toaster = toaster;
  }

  return {
    success(title, options) {
      toaster.success(title, { duration: options?.duration ?? 2600, ...options });
    },
    info(title, options) {
      toaster.info(title, { duration: options?.duration ?? 3200, ...options });
    },
    error(title, options) {
      toaster.error(title, { duration: options?.duration ?? 4500, ...options });
    },
    dispose() {
      toaster.dismiss();
      if (region) region.toaster = undefined;
    },
  };
}
