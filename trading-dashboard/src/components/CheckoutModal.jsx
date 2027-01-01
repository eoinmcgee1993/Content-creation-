import { X, CheckCircle2, Info } from 'lucide-react';
import { TIERS } from '../constants';

export default function CheckoutModal({ tier, onClose, onSuccess }) {
  const t = TIERS[tier];
  const Icon = t.icon;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-[#0f1117] border border-[#D4AF37]/25 rounded-2xl w-full max-w-md shadow-2xl">
        <div className="flex items-center justify-between p-5 border-b border-slate-800/60">
          <div className="flex items-center gap-2">
            <Icon className="w-5 h-5" style={{ color: t.color }} />
            <span className="font-semibold text-slate-100">Try the {t.name} plan</span>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-slate-500 hover:text-slate-300">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl border p-4 space-y-1" style={{ borderColor: `${t.color}30`, background: `${t.color}08` }}>
            <div className="flex justify-between items-baseline">
              <span className="text-lg font-bold text-white">{t.name} Plan</span>
              <span className="text-2xl font-bold font-mono" style={{ color: t.color }}>
                ${t.price}<span className="text-sm text-slate-500">/mo</span>
              </span>
            </div>
            <p className="text-[10px] text-slate-400 font-mono">Example price</p>
          </div>
          <ul className="space-y-2">
            {t.features.map(f => (
              <li key={f} className="flex items-center gap-2 text-xs text-slate-300">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />{f}
              </li>
            ))}
          </ul>
          <div className="flex gap-2 text-xs text-slate-300">
            <Info className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            This is a demo. Switching plans is free, and no payment or card details are taken.
          </div>
          <button onClick={onSuccess}
            className="w-full py-3 rounded-lg text-sm font-mono font-bold border border-[#D4AF37]/50 text-[#D4AF37] bg-amber-950/20 hover:bg-amber-950/40 transition-all">
            Switch demo to {t.name}
          </button>
        </div>
      </div>
    </div>
  );
}
