import React from 'react';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  label?: string;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  size = 'md',
  label,
}) => {
  const isSm = size === 'sm';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex shrink-0 items-center rounded-full p-[2px] transition-colors duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40 disabled:opacity-45 disabled:cursor-not-allowed ${
        isSm ? 'w-[34px] h-[20px]' : 'w-[42px] h-[24px]'
      } ${checked ? 'bg-[var(--accent-primary)]' : 'bg-[var(--border-strong)]'}`}
    >
      <span
        className={`pointer-events-none block rounded-full bg-white shadow-sm transition-transform duration-200 ${
          isSm ? 'w-[16px] h-[16px]' : 'w-[20px] h-[20px]'
        }`}
        style={{
          transitionTimingFunction: 'var(--ease-spring)',
          transform: checked ? (isSm ? 'translateX(14px)' : 'translateX(18px)') : 'translateX(0px)',
        }}
      />
    </button>
  );
};
