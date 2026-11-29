import { useId } from 'react';

/** Brigarr mark: twin sails over a wave, on the violet→blue accent. */
export function Logo(props: { size?: number }) {
  const id = useId();
  const size = props.size ?? 24;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="Brigarr logo">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7c6cf6" />
          <stop offset="1" stopColor="#5b8cff" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${id})`} />
      <path d="M33 12 L33 40 L16 40 Z" fill="#fff" />
      <path d="M36 18 L36 40 L47 40 Z" fill="#fff" opacity=".75" />
      <path d="M12 45 Q32 56 52 45" stroke="#fff" strokeWidth="4" fill="none" strokeLinecap="round" />
    </svg>
  );
}
