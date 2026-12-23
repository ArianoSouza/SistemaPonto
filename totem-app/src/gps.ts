import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import type { GeoCoords } from './types';

function formatPosition(lat: number, lng: number, acc?: number | null): GeoCoords {
  return {
    latitude: lat.toFixed(7),
    longitude: lng.toFixed(7),
    accuracy: (acc ?? 0).toFixed(2),
  };
}

export async function captureNativeOrWebGps(): Promise<GeoCoords> {
  if (Capacitor.isNativePlatform()) {
    const perm = await Geolocation.checkPermissions();
    if (perm.location !== 'granted' && perm.coarseLocation !== 'granted') {
      const req = await Geolocation.requestPermissions({
        permissions: ['location', 'coarseLocation'],
      });
      if (req.location !== 'granted' && req.coarseLocation !== 'granted') {
        throw new Error('Permissão de localização negada nas configurações do Android.');
      }
    }

    // 1a tentativa: alta precisao (GPS + Fused Location)
    try {
      const pos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 10_000,
        maximumAge: 30_000,
      });
      return formatPosition(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
    } catch {
      // Fallback para ambiente fechado (Wi-Fi / Rede do Android)
      const pos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: false,
        timeout: 12_000,
        maximumAge: 60_000,
      });
      return formatPosition(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
    }
  }

  // Fallback web (desenvolvimento em navegador)
  if (!navigator.geolocation) {
    throw new Error('Geolocalização não suportada neste dispositivo.');
  }

  return new Promise<GeoCoords>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve(formatPosition(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy)),
      (err) => reject(new Error(`GPS indisponível (${err.message}).`)),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 }
    );
  });
}
