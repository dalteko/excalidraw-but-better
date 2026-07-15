// Every hosted page carries two things injected at serve time:
//   1. The "made by asking AI — port3000.app" badge (the built-in viral loop —
//      every output is an ad; users' agents do the distribution).
//   2. A live expiry countdown + an abuse-report link (trust & safety, day one).
// Paid resources drop the countdown but keep the badge + abuse link.

import { config } from '../config.js';
import { liveUntil } from './expiry.js';

export function injectFooter(html, r) {
  const deadline = liveUntil(r);
  const paid = (Number(r.paid_until) || 0) > Date.now();
  const abuse = `${config.baseUrl}/abuse?r=${r.resource_id}`;
  const badge = `${config.baseUrl}/?ref=${r.resource_id}`;

  const widget = `
<div id="__port3000" style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;font:12px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0b0f14;color:#cbd5e1;display:flex;gap:12px;align-items:center;justify-content:center;padding:6px 10px;box-shadow:0 -1px 0 rgba(255,255,255,.06)">
  <a href="${badge}" target="_blank" rel="noopener" style="color:#67e8f9;text-decoration:none;font-weight:600">⚡ made by asking AI — port3000.app</a>
  ${paid ? '' : '<span id="__p3k_timer" style="color:#94a3b8"></span>'}
  <a href="${abuse}" target="_blank" rel="noopener" style="color:#64748b;text-decoration:none;margin-left:auto">report</a>
</div>
<script>
(function(){
  var d=${deadline};
  var el=document.getElementById('__p3k_timer');
  if(!el)return;
  function tick(){
    var s=Math.max(0,Math.floor((d-Date.now())/1000));
    if(s<=0){el.textContent='expired — tap to keep it live';return;}
    var dd=Math.floor(s/86400),hh=Math.floor(s%86400/3600),mm=Math.floor(s%3600/60),ss=s%60;
    el.textContent='expires in '+(dd?dd+'d ':'')+String(hh).padStart(2,'0')+':'+String(mm).padStart(2,'0')+':'+String(ss).padStart(2,'0');
  }
  tick();setInterval(tick,1000);
})();
</script>`;

  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, widget + '</body>');
  return html + widget;
}
