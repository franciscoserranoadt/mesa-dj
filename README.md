# PULSO DJ

Mesa de mezclas DJ para móvil y tablet, con 60 temas propios de **KM 0**
(techno, tech house, minimal tech, schranz, hard techno y hardstyle).

- **Web:** https://franciscoserranoadt.github.io/mesa-dj/
- **APK:** pestaña *Releases* → «PULSO DJ (última versión)» → `PulsoDJ.apk`

## Funciones
- 2 platos con onda a color, rejilla de beats, plato táctil (empujar tempo / buscar)
- CUE, PLAY, SYNC con alineado de fase, pitch ±8 / ±16 / ±50 %
- 4 hot cues por plato, loops de 2/4/8/16 beats
- Efectos por plato: eco, reverb, flanger y crush, con control WET
- Mezclador: gain, EQ de 3 bandas con corte total, filtro paso bajo/alto, faders, crossfader, vúmetros
- Grabación de la sesión (se guarda en Descargas/PULSO DJ en Android)
- Biblioteca por estilos con BPM, tono Camelot y aviso de temas que casan en tono
- Carga de tus propios MP3 con detección automática de BPM y del primer beat
- 7 skins: Neón, Hard Rojo, Ácido 303, Synthwave, Gold VIP, Hielo y Carbono

## Estructura
- `index.html`, `css/`, `js/`: la app web
- `tracks/`: los temas en MP3 y `catalog.json`
- `android/`: envoltorio Android (WebView) que se compila con GitHub Actions
