import React, { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
  size?: 'sm' | 'md';
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'secondary',
  size = 'md',
  className = '',
  children,
  ...rest
}) => {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nova-accent)]';
  const sizing = size === 'sm' ? 'min-h-[44px] px-3 py-1.5 text-xs' : 'min-h-[44px] px-4 py-2 text-sm';

  const variants: Record<NonNullable<ButtonProps['variant']>, string> = {
    primary:
      'bg-[var(--nova-cta-bg)] text-[var(--nova-cta-fg)] hover:bg-[var(--nova-cta-hover)] border border-transparent',
    secondary:
      'bg-[var(--nova-surface-muted)] text-[var(--nova-text)] hover:bg-[var(--nova-border)] border border-[var(--nova-border)]',
    ghost:
      'bg-transparent text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] border border-[var(--nova-border)]',
    danger:
      'bg-[var(--nova-error-bg)] text-[var(--nova-error-fg)] hover:opacity-90 border border-[var(--nova-error-border)]',
    success:
      'bg-emerald-600 hover:bg-emerald-500 text-white border border-transparent',
  };

  return (
    <button className={`${base} ${sizing} ${variants[variant]} ${className}`} {...rest}>
      {children}
    </button>
  );
};

export const Surface: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className = '' }) => (
  <div className={`nova-surface ${className}`}>{children}</div>
);

export const SectionHeader: React.FC<{
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  meta?: React.ReactNode;
}> = ({ title, description, actions, meta }) => (
  <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 pb-5 border-b border-[var(--nova-border)]">
    <div className="space-y-1.5 min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-[var(--nova-text)]">
          {title}
        </h2>
        {meta}
      </div>
      {description && (
        <div className="text-xs sm:text-sm text-[var(--nova-text-secondary)] max-w-2xl leading-relaxed">
          {description}
        </div>
      )}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
  </div>
);

export const AlertBanner: React.FC<{
  tone: 'success' | 'error' | 'warning' | 'info';
  children: React.ReactNode;
  className?: string;
}> = ({ tone, children, className = '' }) => {
  const styles: Record<typeof tone, string> = {
    success: 'bg-[var(--nova-success-bg)] border-[var(--nova-success-border)] text-[var(--nova-success-fg)]',
    error: 'bg-[var(--nova-error-bg)] border-[var(--nova-error-border)] text-[var(--nova-error-fg)]',
    warning: 'bg-[var(--nova-warning-bg)] border-[var(--nova-warning-border)] text-[var(--nova-warning-fg)]',
    info: 'bg-[var(--nova-accent-soft)] border-[var(--nova-accent-border)] text-[var(--nova-accent-text)]',
  };

  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'error'
        ? XCircle
        : tone === 'warning'
          ? AlertTriangle
          : Info;

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`px-3.5 py-2.5 rounded-lg border text-xs sm:text-sm flex items-start gap-2.5 ${styles[tone]} ${className}`}
    >
      <Icon className="w-4 h-4 shrink-0 mt-0.5" />
      <div className="min-w-0 flex-1 break-words leading-relaxed">{children}</div>
    </div>
  );
};

export const EmptyState: React.FC<{
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ icon, title, description, action }) => (
  <div className="py-12 px-4 text-center flex flex-col items-center justify-center space-y-2.5">
    {icon && (
      <div className="w-10 h-10 rounded-lg border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)] flex items-center justify-center text-[var(--nova-text-muted)]">
        {icon}
      </div>
    )}
    <p className="text-sm font-medium text-[var(--nova-text)]">{title}</p>
    <p className="text-xs text-[var(--nova-text-muted)] max-w-md leading-relaxed">{description}</p>
    {action && <div className="pt-2">{action}</div>}
  </div>
);

export const FormField: React.FC<{
  label: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}> = ({ label, hint, children, className = '' }) => (
  <div className={`space-y-1.5 ${className}`}>
    <div className="flex items-center justify-between gap-2">
      <label className="block text-xs font-medium text-[var(--nova-text-secondary)]">{label}</label>
      {hint && <span className="text-[11px] font-mono text-[var(--nova-text-muted)]">{hint}</span>}
    </div>
    {children}
  </div>
);

export const CheckboxRow: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
}> = ({ checked, onChange, label, description }) => (
  <label className="flex items-start gap-3 min-h-[44px] py-1.5 cursor-pointer select-none">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 h-4 w-4 rounded border-[var(--nova-border-strong)] bg-[var(--nova-bg-subtle)] accent-[var(--nova-accent)] shrink-0"
    />
    <span className="min-w-0">
      <span className="block text-sm font-medium text-[var(--nova-text)] leading-tight">{label}</span>
      {description && (
        <span className="block text-xs text-[var(--nova-text-muted)] mt-0.5">{description}</span>
      )}
    </span>
  </label>
);

export interface ToastItem {
  id: number;
  tone: 'success' | 'error' | 'info';
  message: string;
}

export const ToastViewport: React.FC<{
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="fixed bottom-16 lg:bottom-5 right-4 left-4 sm:left-auto sm:w-96 z-50 space-y-2 pointer-events-none"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto nova-surface px-3.5 py-2.5 shadow-lg flex items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2 min-w-0">
            {t.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--nova-success-fg)]" />
            ) : t.tone === 'error' ? (
              <XCircle className="w-4 h-4 shrink-0 text-[var(--nova-error-fg)]" />
            ) : (
              <Info className="w-4 h-4 shrink-0 text-[var(--nova-accent-text)]" />
            )}
            <span className="text-[var(--nova-text)] truncate">{t.message}</span>
          </div>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="Dismiss notification"
            className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};

export const ConfirmModal: React.FC<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ open, title, description, confirmLabel, onConfirm, onCancel }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="nova-surface max-w-md w-full p-5 space-y-4 shadow-xl">
        <div className="space-y-1.5">
          <h3 className="text-base font-semibold text-[var(--nova-text)]">{title}</h3>
          <p className="text-xs sm:text-sm text-[var(--nova-text-secondary)] leading-relaxed">{description}</p>
        </div>
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--nova-border)]">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
};
