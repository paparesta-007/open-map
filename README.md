# Global Transit 3D — Mappa Multimodale Live

Piattaforma full-stack per il tracciamento live su globo 3D (**CesiumJS**, tema chiaro cartografico) di **Aerei & Elicotteri**, **Treni (Trenitalia & Italo)**, **Tram**, **Metro**, **Pullman / Bus** e **Navi / Vaporetti**, con **indice spaziale in-memory** (senza Redis) e **Dead Reckoning fluido a 60 FPS**.

## Reti Integrate di Default (Senza API Key)

- **Aerei & Elicotteri (ADS-B)**: `adsb.fi` + `adsb.lol` in parallelo (Nord Italia, Centro-Sud Italia, Europa, USA, Medio Oriente, Asia + fetch istantaneo sulla zona inquadrata).
- **Torino**: **GTT** ufficiale (Bus, Tram linee 3, 4, 9, 10, 13, 15, 16, Metro).
- **Roma**: **ATAC / Roma Mobilità** ufficiale (Bus, Tram linee 2, 3, 5, 8, 14, 19, Metro).
- **Milano & Nazionale**: **Autoguidovie** (area metropolitana milanese/lombarda), **Trenitalia** (Regionali, Suburbani, Intercity, Frecce), **Italo AV** e **FlixBus** *(nota: ATM Milano urbana richiede credenziali E015 aggiungibili in `GTFS_RT_URL`)*.
- **Altre grandi città**: **Napoli** (ANM), **Bologna** (TPER), **Firenze / Toscana** (Autolinee Toscane + Tramvia T1/T2), **Venezia** (ACTV Terra + Vaporetti in laguna), **Bari** (AMTAB), **Helsinki** (HSL Bus/Tram/Metro/Treni), **Boston** (MBTA Subway/Light Rail/Bus).

## API Key Opzionali

- `AISSTREAM_API_KEY` in `backend/.env` — per aggiungere le navi mercantili e crociere globali via [AISStream.io](https://aisstream.io/).
- `GTFS_RT_URL` in `backend/.env` — per aggiungere ulteriori feed GTFS-Realtime `.pb`.
- `VITE_CESIUM_ION_TOKEN` in `frontend/.env` — opzionale per terreno 3D Cesium Ion.

## Funzionalità Principali

- **Percorso Completo & Prossime Fermate**: cliccando su un pullman, tram, metro o treno viene tracciato sul globo 3D l'intero percorso della linea (tratta percorsa attenuata + tratta rimanente evidenziata + pallini fermate) con **direzione / capolinea**, **prossima fermata**, **ETA / ritardo live** (da `TripUpdates` GTFS-RT) e pulsante **Inquadra linea**. Per aerei e navi viene mostrata la traccia GPS reale + rotta proiettata.
- **Estrazione Selettiva GTFS in Streaming / HTTP Range**: scarica e indicizza in RAM solo `routes.txt`, `stops.txt`, `trips.txt` e `shapes.txt` (saltando `stop_times.txt` da >100 MB) con cache LRU limitata e zero memory leak.
- **UI Minimal Light Theme**: palette chiara riposante, dock inferiore minimale, scorciatoia `Esc` per deselezionare e sgancio automatico dell'inseguimento camera al trascinamento manuale.

## Avvio & Test

```powershell
# Avvio simultaneo Backend (porta 4000) + Frontend (porta 5173)
npm run dev

# Esecuzione Unit & Integration Test (Backend + Frontend con Vitest)
npm test
```

Apri `http://localhost:5173` nel browser. Endpoint stato e memoria backend: `http://localhost:4000/health`.
