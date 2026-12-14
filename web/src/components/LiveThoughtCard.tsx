import React, { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ChevronRight } from 'lucide-react';

interface LiveThoughtCardProps {
  thought: string;
  isActiveThinking: boolean;
  expanded: boolean;
  onToggle: () => void;
  titleActive: string;
  titleDone: string;
  charCountLabel: string;
  jumpLatestLabel: string;
}

/**
 * Auto-scrolling live reasoning stream viewer.
 * Keeps the scroll viewport pinned to the newest reasoning lines as tokens stream in,
 * resists false unsticking during large multi-token bursts, and yields cleanly when
 * the user intentionally scrolls upward to inspect earlier thoughts.
 */
export const LiveThoughtCard: React.FC<LiveThoughtCardProps> = ({
  thought,
  isActiveThinking,
  expanded,
  onToggle,
  titleActive,
  titleDone,
  charCountLabel,
  jumpLatestLabel,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickyRef = useRef<boolean>(true);
  const lastScrollTopRef = useRef<number>(0);
  const [pausedScroll, setPausedScroll] = useState(false);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !expanded || !stickyRef.current) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, [thought, expanded]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Only disengage auto-scroll when the user genuinely scrolled upward
    if (el.scrollTop < lastScrollTopRef.current - 4 && distFromBottom > 32) {
      stickyRef.current = false;
      setPausedScroll(true);
    } else if (distFromBottom <= 24) {
      stickyRef.current = true;
      setPausedScroll(false);
    }
    lastScrollTopRef.current = el.scrollTop;
  };

  const jumpToLatest = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = scrollRef.current;
    stickyRef.current = true;
    setPausedScroll(false);
    if (el) {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
    }
  };

  return (
    <div className="surface-card rounded-xl overflow-hidden animate-message-in">
      <div className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 font-medium min-w-0">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isActiveThinking
                  ? 'bg-[var(--accent-primary)] animate-pulse-dot'
                  : 'bg-[var(--ink-muted)]/60'
              }`}
            />
            <span className="truncate">{isActiveThinking ? titleActive : titleDone}</span>
            <span className="font-mono-tech text-[11px] font-normal text-[var(--ink-muted)] shrink-0">
              {charCountLabel}
            </span>
          </span>
          <ChevronRight
            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-200 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </button>
        {expanded && pausedScroll && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] hover:opacity-90 shrink-0 cursor-pointer"
          >
            <ArrowDown className="w-3 h-3" />
            {jumpLatestLabel}
          </button>
        )}
      </div>
      <div className="accordion-grid" data-open={expanded ? 'true' : 'false'}>
        <div>
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="px-3.5 py-2.5 hairline-t bg-[var(--bg-recessed)]/70 text-[12.5px] text-[var(--ink-secondary)] whitespace-pre-wrap break-words leading-relaxed max-h-64 overflow-y-auto"
          >
            {thought}
          </div>
        </div>
      </div>
    </div>
  );
};
