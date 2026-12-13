import { create } from 'zustand';

// ─── Toast Store ────────────────────────────────────────────
export const useToastStore = create((set) => ({
  toasts: [],
  addToast: (message, type = 'error', duration = 4000) => {
    const id = Date.now() + Math.random();
    set((state) => ({ toasts: [...state.toasts, { id, message, type, duration }] }));
    setTimeout(() => {
      set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
    }, duration);
  },
  removeToast: (id) => {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
  },
}));

// ─── Shorthand helpers ──────────────────────────────────────
export const toast = {
  error: (msg, duration) => useToastStore.getState().addToast(msg, 'error', duration),
  success: (msg, duration) => useToastStore.getState().addToast(msg, 'success', duration),
  warning: (msg, duration) => useToastStore.getState().addToast(msg, 'warning', duration),
  info: (msg, duration) => useToastStore.getState().addToast(msg, 'info', duration),
};
