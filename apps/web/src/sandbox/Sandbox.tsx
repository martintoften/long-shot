import { useRef, useState } from "react";
import type { LatLng } from "@maptap/shared";
import { GlobeView, type GlobeHandle, type HeatPoint } from "../globe/GlobeView.tsx";
import "./sandbox.css";

const SAMPLE_RESULT = { truth: { lat: 59.91, lng: 10.75 }, guess: { lat: 55.68, lng: 12.57 } };

const SAMPLE_CITIES: [string, number, number][] = [
  ["Oslo", 59.91, 10.75], ["Lagos", 6.52, 3.38], ["Lima", -12.05, -77.04], ["Tokyo", 35.68, 139.69],
  ["Cairo", 30.04, 31.24], ["Sydney", -33.87, 151.21], ["Reykjavik", 64.15, -21.94], ["Nairobi", -1.29, 36.82],
  ["Mumbai", 19.08, 72.88], ["Santiago", -33.45, -70.67], ["Anchorage", 61.22, -149.9], ["Jakarta", -6.21, 106.85],
  ["Toronto", 43.65, -79.38], ["Madrid", 40.42, -3.7], ["Tehran", 35.69, 51.39], ["Bogota", 4.71, -74.07],
  ["Kinshasa", -4.44, 15.27], ["Manila", 14.6, 120.98], ["Perth", -31.95, 115.86], ["Havana", 23.11, -82.37],
  ["Ulaanbaatar", 47.89, 106.91], ["Dakar", 14.72, -17.47], ["Helsinki", 60.17, 24.94], ["Auckland", -36.85, 174.76],
  ["Mexico City", 19.43, -99.13], ["Buenos Aires", -34.6, -58.38], ["Karachi", 24.86, 67.0], ["Seoul", 37.57, 126.98],
  ["Cape Town", -33.92, 18.42], ["Athens", 37.98, 23.73], ["Denver", 39.74, -104.99], ["Hanoi", 21.03, 105.85],
  ["Addis Ababa", 9.03, 38.74], ["Novosibirsk", 55.0, 82.93], ["Riyadh", 24.71, 46.68], ["Quito", -0.18, -78.47],
  ["Antananarivo", -18.88, 47.51], ["Vancouver", 49.28, -123.12], ["Dhaka", 23.81, 90.41], ["Nuuk", 64.18, -51.72],
];

const SAMPLE_HEAT: HeatPoint[] = SAMPLE_CITIES.map(([label, lat, lng], i) => ({
  label,
  lat,
  lng,
  value: (i * 37) % 41 / 40,
}));

export default function Sandbox() {
  const globe = useRef<GlobeHandle>(null);
  const [held, setHeld] = useState<LatLng | null>(null);

  const clear = () => {
    globe.current?.setPin(null);
    globe.current?.showResult(null);
    globe.current?.showHeat(null);
    setHeld(null);
  };

  return (
    <div className="sandbox">
      <GlobeView ref={globe} selectionEnabled onSelect={setHeld} />
      <output className="sandbox-readout" data-testid="readout">
        {held ? `${held.lat.toFixed(3)}, ${held.lng.toFixed(3)}` : "Hold on the globe"}
      </output>
      <div className="sandbox-actions">
        <button onClick={() => globe.current?.showResult(SAMPLE_RESULT)}>Result</button>
        <button onClick={() => globe.current?.showHeat(SAMPLE_HEAT)}>Heat</button>
        <button onClick={() => globe.current?.flyTo({ lat: 0, lng: 0 })}>Fly 0,0</button>
        <button onClick={clear}>Clear</button>
      </div>
    </div>
  );
}
