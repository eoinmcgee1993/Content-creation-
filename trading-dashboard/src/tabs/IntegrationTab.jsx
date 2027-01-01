import { CheckCircle2 } from 'lucide-react';
import Card from '../components/Card';

export default function IntegrationTab({ broker, setBroker, connected, handleBrokerConnect }) {
  return (
    <Card gold>
      <div className="flex items-center gap-2 mb-3">
        <span className="text-sm font-semibold text-slate-100">Simulate a Broker Connection</span>
        {connected && <CheckCircle2 className="w-4 h-4 text-emerald-400 ml-auto" />}
      </div>
      <p className="text-xs text-slate-300 mb-4 leading-relaxed">
        This demo doesn't connect to any broker, so it never asks for API keys or passwords. Pick a broker to see its name on your simulated orders.
      </p>
      <div className="flex gap-2 mb-4">
        {['Bybit', 'Blofin', 'Exness'].map(b => (
          <button key={b} onClick={() => setBroker(b)}
            className={`px-3 py-1.5 rounded text-[11px] font-mono border transition-all ${broker === b ? 'border-[#D4AF37]/50 text-[#D4AF37] bg-amber-950/30' : 'border-slate-700 text-slate-400 hover:border-slate-600'}`}>
            {b}
          </button>
        ))}
      </div>
      <button onClick={handleBrokerConnect}
        className={`w-full py-2.5 rounded text-xs font-mono font-bold border transition-all ${connected ? 'border-emerald-500/40 text-emerald-400 bg-emerald-950/20' : 'border-[#D4AF37]/50 text-[#D4AF37] bg-amber-950/20 hover:bg-amber-950/40'}`}>
        {connected ? `✓ ${broker} connected (simulated)` : `Simulate ${broker} connection`}
      </button>
    </Card>
  );
}
