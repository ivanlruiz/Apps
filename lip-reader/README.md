# Lector de labios

Página web que **lee los labios** con la cámara del celular o en videos. Aprende las frases que
tú le enseñas y después las reconoce sin internet. Las imágenes de la cámara y los videos no salen
de tu dispositivo.

**[▶ Abrir el Lector de labios](https://ivanlruiz.github.io/Apps/lip-reader/)** (hay que
[activar GitHub Pages](#publicarla-en-internet-una-sola-vez) una vez)

## Qué puedes hacer

- **Enseñarle frases**: escribes una frase («tengo sed», «llama a la enfermera») y te grabas
  diciéndola unas 5 veces. Sirve cualquier idioma, porque aprende de tus ejemplos.
- **En vivo**: mueves los labios frente a la cámara y la app muestra la frase en grande y la dice
  en voz alta. Sirve para hablar sin voz. Con la cámara trasera puedes leer a otra persona.
- **Video**: eliges un video del celular y la app busca los momentos en que la persona habla:
  - reconoce las frases que le enseñaste,
  - te deja ver cada fragmento en cámara lenta, en bucle y con la boca ampliada, para escribir tú
    lo que dice,
  - aprende de lo que escribes con el botón **Enseñar**,
  - y lo exporta como subtítulos (`.srt`) o como texto.
- **Corregirla**: si se equivoca, tocas **Corregir**, eliges la frase correcta y aprende de ese ejemplo.
- **Precisión estimada**: la pestaña Frases calcula qué tan bien distingue tus frases y avisa
  cuáles se confunden entre sí.
- **Copia de seguridad**: guarda tus frases en un archivo `.json` para pasarlas a otro dispositivo.
- **Instalarla**: en el menú del navegador, **Agregar a la pantalla principal**. Después funciona
  sin internet.

## Primeros pasos

1. Abre la app y ve a **Frases**. Escribe una frase o toca una sugerencia.
2. Toca **Grabar**. Di la frase moviendo bien los labios (no hace falta voz), cierra la boca un
   segundo y repite. La app guarda cada repetición sola; también puedes mantener pulsado el botón
   mientras hablas.
3. Haz lo mismo con al menos otra frase. Arriba aparece la precisión estimada.
4. Ve a **En vivo** y toca **Empezar**, o a **Video** y elige un video.

La primera vez se descarga el detector de caras (unos 6 MB). Después queda guardado.

## Consejos para que acierte más

- Buena luz de frente, la cara cerca y mirando a la cámara.
- Frases que se vean distintas en la boca: «agua» y «baño» se distinguen mejor que «paso» y «vaso».
- Al menos 3 ejemplos por frase, mejor 5. Si dos frases se confunden, graba más ejemplos de las dos.
- Una pausa con la boca cerrada entre frase y frase: así sabe dónde empieza y termina cada una.
- Si no nota cuando hablas, sube la **sensibilidad** en Ajustes; si «lee» frases cuando no dices nada,
  bájala.

## Qué puede y qué no

- Reconoce **solo las frases que le enseñaste**, y funciona mejor con la persona que grabó los ejemplos.
  Cada persona puede grabar los suyos.
- Si algo no se parece lo suficiente a ninguna frase, dice **«No lo entendí»** y propone las más parecidas.
- Muchos sonidos se ven iguales en los labios (*p*, *b* y *m*, por ejemplo), así que las frases muy
  parecidas se confunden. Ni las personas expertas en leer labios entienden todo.
- **Leer cualquier frase sin enseñársela antes** necesita un modelo de inteligencia artificial grande
  que corra en una computadora. Esa parte se agregará más adelante.

## Privacidad

Todo se procesa en el navegador. La cámara, los videos y tus frases no se envían a ningún sitio: las
frases se guardan en el propio navegador. La página solo descarga
[MediaPipe](https://ai.google.dev/edge/mediapipe) (de jsDelivr) y su modelo de la cara (de Google), y
una regla de seguridad de la página impide que se conecte a cualquier otro sitio. Se usa la versión
0.10.35 de MediaPipe porque las 1.x envían estadísticas de uso a Google.

## Publicarla en internet (una sola vez)

La app es una página estática: GitHub Pages la sirve gratis y con `https://`, que es obligatorio para
usar la cámara.

1. En GitHub, abre el repositorio y ve a **Settings → Pages**.
2. En **Build and deployment**, elige **Source: Deploy from a branch**, la rama **main** y la carpeta
   **/ (root)**, y toca **Save**.
3. En uno o dos minutos la app queda en **https://ivanlruiz.github.io/Apps/lip-reader/**.

Cada cambio que llegue a esa rama se publica solo.

## Probarla en tu ordenador

```bash
cd lip-reader
python3 -m http.server 8000
```

Abre **http://localhost:8000**. La cámara funciona en `localhost` sin `https`.

## Cómo funciona

```
cámara o video ─▶ MediaPipe Face Landmarker (en el navegador, 478 puntos de la cara)
                   │
                   ▼
   geometry.js  pasa los labios a un sistema de coordenadas de la cara: no cambia al
                mover, girar o acercar la cabeza (la unidad es la distancia entre los ojos)
                   │
                   ▼
   features.js  29 medidas por imagen: anchos, alturas y áreas de los labios, mandíbula
                y coeficientes de expresión de la boca, relativas a la boca en reposo
                   │
                   ▼
   segmenter.js detecta cuándo empieza y termina una frase por cuánto se mueve la boca;
                el nivel de reposo se aprende solo
                   │
                   ▼
   classifier.js compara la frase con cada ejemplo con DTW (alinea dos versiones dichas
                a distinta velocidad) y elige el más parecido; la seguridad baja si no se
                parece lo suficiente a ninguno
```

- `camera.js` abre la cámara y une las piezas; `video.js` analiza un video completo.
- `store.js` guarda las frases y los ejemplos en IndexedDB.
- `sw.js` guarda la app y el detector para que funcione sin internet.

## Pruebas

```bash
cd lip-reader
npm test                                 # pruebas rápidas, sin navegador
python3 tests/e2e/make_videos.py         # genera videos de prueba (numpy, Pillow y ffmpeg)
node tests/e2e/e2e.mjs                   # la app entera en Chromium (necesita Playwright)
```

Las pruebas rápidas usan caras sintéticas: comprueban que las medidas no cambian al girar la cabeza,
que se detectan las frases y que se reconocen con pocos ejemplos.

La prueba completa usa una foto de dominio público (Eileen Collins, de la NASA) a la que se le anima
la boca. Enseña tres frases con una cámara simulada, las lee en vivo, transcribe un video, comprueba
que una frase no enseñada sale como «No lo entendí», aprende de un video y prueba la copia de
seguridad.
