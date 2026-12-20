'use client';

import type { CollectionPoint, MapShelter } from '@kk/core';
import { CircleMarker, MapContainer, TileLayer, Tooltip } from 'react-leaflet';
import { temp } from '../lib/format';

/** Shelters at their approximate (locality) position. Lime: needs posted tonight; black: collection points. */
export default function BoardMap({ shelters, points, labels }: { shelters: MapShelter[]; points: CollectionPoint[]; labels: { slept: string; point: string } }) {
  return (
    <MapContainer center={[28.64, 77.2]} zoom={11} scrollWheelZoom={false} className="map" aria-label="Map of shelters">
      <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
      {shelters.map((s) => (
        <CircleMarker
          key={s.nsCode}
          center={[s.lat, s.lon]}
          radius={Math.max(4, Math.min(14, Math.sqrt(s.lastNightOcc ?? 0)))}
          pathOptions={s.hasNeed ? { color: '#1c2b26', weight: 2, fillColor: '#8fbf9f', fillOpacity: 0.95 } : { color: '#8a8d91', weight: 1, fillColor: '#c8c8c8', fillOpacity: 0.35 }}
        >
          <Tooltip>
            <b>{s.name}</b> (NS {s.nsCode})
            <br />
            {s.lastNightOcc ?? '–'} / {s.capacity} {labels.slept}, {temp(s.tMinTonight)}
          </Tooltip>
        </CircleMarker>
      ))}
      {points.map((p) => (
        <CircleMarker key={p.pointId} center={[p.lat, p.lon]} radius={7} pathOptions={{ color: '#ffffff', weight: 3, fillOpacity: 1, fillColor: '#1c2b26' }}>
          <Tooltip>
            <b>{p.name}</b>
            <br />
            {labels.point}
          </Tooltip>
        </CircleMarker>
      ))}
    </MapContainer>
  );
}
