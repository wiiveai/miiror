import { $, $$, esc, reducedMotion } from '../dom';
import type { Readout } from '../readout/types.gen';
import { regionStep } from '../timing/step';
import type { Ctx, Section } from './ctx';

const km = (n: number): string => String(n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);

/** The particle layer calls this each frame the map is up, to size the dashed ring around the visitor. */
export function sizeRing(diameterPx: number): void {
  const ring = $('#ring');
  ring.style.width = ring.style.height = diameterPx + 'px';
  $('#ringLabel').style.marginTop = (diameterPx / 2 + 12) + 'px';
}

/** Sets the clock against the network. The clock is the browser's, the rest is the edge's. */
export function vpnLine(city: string, readout: Readout | null): string {
  const a = readout?.anonymizer, geo = readout?.geo;
  const kind = a?.tor ? 'a Tor exit' : a?.vpn ? 'a VPN' : a?.proxy ? 'a proxy' : a?.datacenter ? 'a data centre' : null;
  const place = [geo?.city, geo?.country].filter(Boolean).join(', ');
  if (kind) return `Your network address belongs to ${kind}. Your clock still says ${city}.`;
  if (place) return `Your clock says ${city}. Your network says ${place}. Sites set the two against each other, and a mismatch means a VPN.`;
  return `Your clock says ${city}. Sites set that against where your network says you are, and a mismatch means a VPN.`;
}

/** 02 Where you are: network guess, round-trip timing, then the exact spot if the visitor asks for it. */
export function s02({ signals: S, readout, hud, particles, recorder }: Ctx): Section {
  const geo = readout?.geo, tcp = readout?.tcp;
  const radius = geo?.radiusKm ?? null, dist = tcp?.distanceKm ?? null, rtt = tcp?.rttMs ?? null;
  const stepNet = $('#stepNet'), stepTime = $('#stepTime'), stepGeo = $('#stepGeo');
  const ring = $('#ring'), label = $('#ringLabel'), msg = $('#geoMsg'), btn = $<HTMLButtonElement>('#geoBtn');
  let best: number | null = null;
  /** True once the browser gave its own position. Nothing slower may draw over that. */
  let exact = false;

  /** n: 1 network guess, 2 timing, 3 the browser's own answer. */
  const narrow = (n: 1 | 2 | 3, text: string) => {
    particles.setMap([.95, .95, .55, .1][n], [1, 1, 1.7, 3.3][n]);
    ring.classList.add('on'); label.classList.add('on'); label.textContent = text;
  };

  if (radius != null) {
    stepNet.hidden = false;
    $('#netMsg').textContent = `Your network address puts you inside this circle. It's about ${km(radius * 2)} km wide.`;
    if (geo?.source) { const src = $('#netSrc'); src.hidden = false; src.textContent = `From ${geo.source}.`; }
  }
  if (rtt != null && dist != null) {
    stepTime.hidden = false;
    $('#timeMsg').textContent = `Our server timed the round trip to you: ${km(rtt)} ms. A signal can only go so far in that time, so you're within about ${km(dist)} km. That's approximate.`;
  }
  if (tcp?.hops != null) {
    $('#route').hidden = false;
    const rows: [string, string, string][] = [['1', 'miiror edge', ''], ['', `${tcp.hops} hops in between`, ''], ['', 'You', rtt != null ? `${km(rtt)} ms away` : '']];
    $('#hops').innerHTML = rows.map((r) => `<li><span>${r[0]}</span><b>${esc(r[1])}</b><span>${esc(r[2])}</span></li>`).join('');
  }
  $('#vpn').textContent = vpnLine(S.city, readout);

  btn.addEventListener('click', () => {
    const t = performance.now();
    if (!navigator.geolocation) { msg.textContent = 'This browser has no location to give. Good browser.'; return; }
    msg.textContent = 'Your browser is asking you now.';
    // Only the accuracy is read. The coordinates aren't kept, drawn or sent.
    navigator.geolocation.getCurrentPosition((pos) => {
      S.geoSecs = ((performance.now() - recorder.t0) / 1000).toFixed(0);
      exact = true;
      narrow(3, `± ${Math.max(1, Math.round(pos.coords.accuracy))} m`);
      $$('#steps li').forEach((li) => li.classList.add('on')); $('#pin').classList.add('on');
      msg.textContent = `There you are, ${((performance.now() - t) / 1000).toFixed(1)} seconds after you said yes. This position stays in this tab.`;
      btn.hidden = true; hud.read('precise position');
    }, (err) => {
      stepGeo.classList.add('on');
      msg.textContent = err.code === 1
        ? (best != null ? `Good call. We still have you to about ${km(best)} km.` : 'Good call.')
        : "Your browser wouldn't give it up. Good browser.";
    }, { enableHighAccuracy: true, timeout: 12000 });
  });

  return {
    enter() {
      hud.read('clock against network');
      if (radius != null) { best = radius; stepNet.classList.add('on'); narrow(1, `± ${km(radius)} km`); hud.read('network location'); }
      const network = geo?.lat != null && geo.lon != null && radius != null ? { lat: geo.lat, lon: geo.lon, km: radius } : null;
      void regionStep({ network, best: () => best, narrowTo: (r) => { best = r; if (!exact) narrow(2, `± ${km(r)} km`); }, hud });
      if (rtt == null || dist == null) return;
      setTimeout(() => {
        stepTime.classList.add('on'); hud.read('round-trip time');
        $('#pings').textContent = [`${km(rtt)} ms round trip`, tcp?.hops != null ? `${tcp.hops} hops` : ''].filter(Boolean).join(' · ');
        if (tcp?.hops != null) hud.read('hop count');
        if (best == null || dist < best) { best = dist; if (!exact) narrow(2, `≈ ${km(dist)} km`); }
      }, reducedMotion() ? 0 : 1800);
    },
  };
}
