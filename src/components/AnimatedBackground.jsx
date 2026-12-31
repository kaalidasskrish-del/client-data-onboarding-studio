import { motion, useReducedMotion, useScroll, useTransform } from 'motion/react';

const tiles = [
  { kind: 'csv', label: 'customers.csv', className: 'tile-a', delay: 0, dur: 9 },
  { kind: 'avatar', label: 'New customer', className: 'tile-b', delay: 1.2, dur: 11 },
  { kind: 'check', label: 'Row approved', className: 'tile-c', delay: 0.6, dur: 10 },
  { kind: 'chart', label: 'Import health', className: 'tile-d', delay: 1.8, dur: 12 },
  { kind: 'mail', label: 'email matched', className: 'tile-e', delay: 0.3, dur: 10.5 },
  { kind: 'phone', label: 'phone cleaned', className: 'tile-f', delay: 2.1, dur: 11.5 },
];

function TileArt({ kind }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' };
  if (kind === 'csv') return (<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="8" y="6" width="32" height="36" rx="6" {...common}/><path d="M8 18h32M8 30h32M20 6v36M32 6v36" {...common}/></svg>);
  if (kind === 'avatar') return (<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="17" r="8" {...common}/><path d="M8 42c3-9 9-13 16-13s13 4 16 13" {...common}/></svg>);
  if (kind === 'check') return (<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="17" {...common}/><path d="m16 24 6 6 11-12" {...common}/></svg>);
  if (kind === 'chart') return (<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 40h34M13 34V24M24 34V14M35 34V19" {...common}/><path d="m12 22 11-8 7 4 8-9" {...common}/></svg>);
  if (kind === 'mail') return (<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="12" width="36" height="25" rx="5" {...common}/><path d="m8 15 16 12 16-12" {...common}/></svg>);
  return (<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M14 7h7l3 10-5 4a24 24 0 0 0 8 8l4-5 10 3v7a4 4 0 0 1-4 4C22 37 11 26 10 11a4 4 0 0 1 4-4Z" {...common}/></svg>);
}

export default function AnimatedBackground() {
  const reduce = useReducedMotion();
  const { scrollY } = useScroll();
  const ySlow = useTransform(scrollY, [0, 900], [0, reduce ? 0 : -46]);
  const yFast = useTransform(scrollY, [0, 900], [0, reduce ? 0 : 34]);

  const float = (dur, delay, amp = 16) => reduce ? {} : {
    animate: { y: [0, -amp, 0], x: [0, amp * 0.45, 0], rotate: [0, 2.5, 0] },
    transition: { duration: dur, delay, repeat: Infinity, ease: 'easeInOut' },
  };

  return (
    <div className="bg-scene" aria-hidden="true">
      <motion.div className="bg-layer" style={{ y: ySlow }}>
        <motion.span className="orb orb-peach" {...float(16, 0, 34)} />
        <motion.span className="orb orb-teal" {...float(19, 1.5, 28)} />
        <motion.span className="orb orb-plum" {...float(22, 0.8, 38)} />
        <motion.span className="orb orb-gold" {...float(14, 2.2, 22)} />
        <span className="bg-ring ring-a" /><span className="bg-ring ring-b" />
        <span className="bg-dots dots-a" /><span className="bg-dots dots-b" />
      </motion.div>
      <motion.div className="bg-layer" style={{ y: yFast }}>
        {tiles.map((t) => (
          <motion.div key={t.kind} className={`float-tile ${t.className}`} {...float(t.dur, t.delay, 14)}>
            <TileArt kind={t.kind} /><span>{t.label}</span>
          </motion.div>
        ))}
      </motion.div>
    </div>
  );
}
