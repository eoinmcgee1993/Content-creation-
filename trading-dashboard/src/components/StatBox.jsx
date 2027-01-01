export default function StatBox({ label, value, sub, color = 'text-white' }) {
  return (
    <div className="bg-slate-900/50 rounded-lg p-3 border border-slate-800/50">
      <p className="text-[9px] text-slate-500 uppercase tracking-widest font-mono mb-1">{label}</p>
      <p className={`text-lg font-bold font-mono ${color}`}>{value}</p>
      {sub && <p className="text-[10px] text-slate-500 font-mono mt-0.5">{sub}</p>}
    </div>
  );
}
