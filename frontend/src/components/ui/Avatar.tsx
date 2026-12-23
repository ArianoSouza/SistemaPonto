const PALETTE = [
  'bg-blue-50 text-blue-700 ring-blue-600/15',
  'bg-emerald-50 text-emerald-700 ring-emerald-600/15',
  'bg-violet-50 text-violet-700 ring-violet-600/15',
  'bg-amber-50 text-amber-700 ring-amber-600/15',
  'bg-sky-50 text-sky-700 ring-sky-600/15',
  'bg-rose-50 text-rose-700 ring-rose-600/15',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'PS';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function Avatar({
  name,
  size = 'md',
}: {
  name: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const color = PALETTE[hashName(name) % PALETTE.length];
  const dims =
    size === 'sm'
      ? 'h-7 w-7 text-[11px]'
      : size === 'lg'
        ? 'h-11 w-11 text-sm'
        : 'h-9 w-9 text-xs';

  return (
    <div
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold ring-1 select-none ${color} ${dims}`}
      aria-hidden="true"
    >
      {getInitials(name)}
    </div>
  );
}
