# WoopieTodo – Hinweise für Claude

Private Haushalts-App für Holger („Wookie“, Pfote) und Loreen („Püppi“, Blume).
Zweck: Brain-Dump per Sprache. Aufgaben und Einkäufe einsprechen, Unterlagen
(Mails, Screenshots, PDFs) landen bei der passenden Aufgabe. Genutzt auf dem
Küchen-Tablet, zwei iPhones (Safari, auch vom Home-Bildschirm) und am Desktop.

Mit Holger auf Deutsch sprechen, kurz und ohne Technik-Jargon. Er ist kein
Entwickler, aber Produktmensch: Er beurteilt Ergebnisse, nicht Code.

## Arbeitsweise mit Holger

- Neue Ideen und Design-Änderungen erst als **klickbaren Prototyp im Design-Canvas**
  (Artifact „WoopieTodo – Konzept“, https://claude.ai/artifact/49aD659MWDw6rNfMDYGKfa),
  nicht direkt im Code. Erst nach „entwickeln und hochladen“ umsetzen.
- Nach einem Fix ohne Rückfrage selbst hochladen (Holger: „bei zukünftigen bitte“).
- Holger arbeitet im normalen Chat, nicht im Code-Reiter. Diese Datei bei **jeder** Version
  nachziehen (neue Regeln, Entscheidungen, Stolperfallen), damit ein neuer Chat nahtlos weitermachen kann.
- Bei Fehlern erst Fakten sammeln, nicht raten. Beispiel aus der Mail-Suche: Die Diagnose-Zeile
  unter „Zuletzt zugeordnet“ hat gezeigt, dass Mailtrap gar keinen Anhang lieferte. Drei Versionen
  davor hatten an der falschen Stelle gebessert.
- Ehrlich sagen, was nur gegen Nachbauten getestet wurde und nicht auf einem echten iPhone
  oder mit echten Diensten.

## Hosting und Veröffentlichen

- GitHub `holgermoewes/woopietodo`, Branch `main`. Render baut bei jedem Push automatisch
  (Web-Service `woopietodo`, Frankfurt, Plan starter, Disk `/var/data`).
- In `render.yaml` den Service-Namen **nie ändern**: Ein neuer Name legt einen zweiten
  Service mit leerer Festplatte an.
- Baut Render nicht: im Dashboard „Manual Deploy → Deploy latest commit“.
- Bei **jeder** Version drei Stellen hochzählen:
  1. `version` in `package.json`
  2. die ersten zwei `version`-Einträge in `package-lock.json`
  3. Cache-Name `woopietodo-X.Y.Z` in `public/sw.js`. Ohne neuen Namen zeigen die iPhones die alte Version.
- Commit-Nachricht kurz, auf Deutsch, mit Versionsnummer vorn („0.4.12: …“).
- Geheimnisse (API-Schlüssel, Tokens, Cookies) nie in den Chat, ins Repo oder in Logs.
  Sie liegen als Umgebungsvariablen bei Render oder in `db.json` auf der Render-Disk.

## Technik

- Node 22, ES-Module, Express. Kein Build-Schritt, kein Framework.
- Daten: eine JSON-Datei `db.json` in `DATA_DIR` (`lib/store.js`: `getDb()`, `save()`, `newId()`).
  Dateien (Anhänge, Vorschaubilder, Audio) im Unterordner daneben.
- KI: Claude Messages API (`claude-haiku-5-5`, änderbar über `CLAUDE_MODEL`) mit erzwungenem Tool
  `eintraege_speichern` (`lib/ai.js`). Jede Aufgabe hat dort `titel`, `frist` und `notiz`. OpenAI Whisper für Spracherkennung. Ohne Schlüssel gibt es
  einfache Ersatzwege, die App läuft dann weiter.
- Mail-Eingang: Mailtrap Inbound (`lib/mailtrap.js`), Webhook und Abruf alle 2 Minuten. Die Originalmail
  (`raw_message_url`) wird selbst mit mailparser zerlegt, die Anhangsliste von Mailtrap ist nur der
  Ersatzweg. Kein Zugriff auf echte Postfächer: Holger will das ausdrücklich nicht.
- Unterlagen (`lib/docs.js`): QR-Suche mit jsQR und sharp. PDFs werden mit pdfjs-dist und
  @napi-rs/canvas gezeichnet (`lib/pdf.js`), weil sharp keine PDFs lesen kann.
- Google Keep (`lib/keep.js`): inoffizielle Anmeldung wie die Android-Keep-App, mit einem
  **Hilfskonto**, mit dem nur die „Einkaufsliste“ geteilt ist. Neue Einträge landen jede Minute
  in der Einkaufsliste und werden in Keep abgehakt. Die Anmeldung bei `android.clients.google.com`
  muss über `node:https` laufen (Google lehnt ALPN ab, also kein `fetch`).
- Notizen beim Einsprechen (seit 0.4.13): Signalwörter „Notiz“, „Info dazu“, „Hinweis“, „Anmerkung“
  hängen alles danach an die Aufgabe direkt davor. Claude erkennt Zusätze (wie, womit, wo, für wen)
  auch ohne Signalwort. Im Zweifel lieber eine eigene Aufgabe als etwas verschlucken. Das einfache
  Zerlegen ohne KI (`fallbackSplit`) versteht nur die Signalwörter, auch wenn das Diktat nach dem
  Signalwort einen Punkt setzt („…, Notiz. Rotes Band …“). „Hinweisschild“ zählt nicht als Signalwort.
  Die Notiz steht wie gewohnt auf der Karte, die Übersicht nach dem Einsprechen zeigt sie nicht.
- Einkaufsliste (`lib/shop.js`): 13 Abteilungen in Supermarkt-Reihenfolge, Stichwortlisten,
  gelernte Abteilungen, Mengen getrennt vom Produkt, Duplikate zusammengelegt.
- Oberfläche: `public/app.js` ist Vanilla-JS. Helfer `h()` baut Elemente, `fill()` füllt sie
  (filtert null/false, sonst steht „null“ als Text da), `api()` holt Daten. `api()` markiert
  Netzwerkfehler mit `{network:true}` und bricht nach 12 s ab, bei Uploads nach 180 s.
- Offline: Warteschlange `wt-queue` in localStorage, optimistisches Abhaken. Der Service Worker
  holt erst aus dem Netz, dann aus dem Cache (5 s Zeitlimit).

## Design-Regeln (festgelegt, nicht ohne Rückfrage ändern)

- Schriften: **Young Serif** für Überschriften (immer Stärke 400), **DM Sans** für Text,
  Aufgaben-Titel in Stärke 500. Keine Schreibschrift.
- Farben: Rot `#C75A2E`, kleine rote Schrift `#A84A22`, Grün `#6E7A3F`.
  Hintergrund-Verlauf „Petrol zart“: `linear-gradient(180deg,#F5F2EA 0%,#E3E9E6 55%,#CCDADD 100%)`.
- Aufgaben: jede eine eigene weiße Karte (8 px Abstand, leichter Schatten), zwei Gruppen
  „Mit Termin“ (nach Frist) und „Alles andere“ (neueste zuerst).
- Tusch und Konfetti beim Erledigen bleiben.
- Einkauf: eigener Reiter mit Kacheln (3 Spalten), Name oben links mit automatisch kleinerer Schrift, Menge unten.
- Fenster (Unterlagen, Eingesprochenes) gleiten schnell von unten herein und wieder hinaus.
- App-Symbol (seit 0.4.14, Vorschlag B „Petrol zart“ im Canvas): Hintergrund-Verlauf Petrol zart, weißes
  abgerundetes Quadrat mit rotem Häkchen `#C75A2E`. Dateien `public/icon.svg` (mit runden Ecken, für den Browser-Tab),
  `apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png` (eckig, ohne Transparenz).
- Abgelehnt, nicht wieder vorschlagen: Kategorie-Symbole, Farbpunkte, Kaufschriften wie Hillstown.

## iPhone-Stolperfallen (alle schon einmal aufgetreten)

- **Seitliches Scrollen:** Nichts darf über den Rand ragen. `html{overflow-x:hidden}`,
  `body{overflow-x:clip}`. Toasts und Hinweise beim Herunterziehen nicht mit `left:50%` plus Verschieben positionieren.
- **Graues Aufleuchten beim Tippen:** `-webkit-tap-highlight-color:transparent` auf `*`.
- **Flackern der Statusleiste** beim Öffnen von Fenstern: Die Fenster bleiben dauerhaft im DOM
  (`visibility` plus Transition, kein `display:none`). Die Abdunkelung ist oben transparent und
  wird erst ab etwa 24 px dunkel.
- **Klebende Elemente** bilden einen eigenen Stapelkontext: `.side` ist deshalb `position:static`,
  sonst liegt das Fenster unter der Abdunkelung.
- **App-Symbol nur ein Buchstabe:** Das iPhone liest kein SVG-Symbol. Es braucht `<link rel="apple-touch-icon">`
  mit einem PNG ohne Transparenz (Transparentes wird schwarz). Die PNGs stehen in `OPEN_PATHS` in `server.js`,
  weil das iPhone sie ohne Anmeldung abholt. Ein schon gespeichertes Symbol tauscht das iPhone nicht aus:
  vom Home-Bildschirm löschen und neu hinzufügen. Neu erzeugen: SVG mit sharp in PNG umwandeln (`flatten`).
- **Schriftgröße messen** erst nach `document.fonts.ready`, sonst misst man die Ersatzschrift.

## Testen

Im Repo gibt es keine Tests. Bisher wurde so geprüft:
- Server mit einem Testpasswort und eigenem `DATA_DIR` starten. Claude, Mailtrap und Keep durch kleine
  Nachbauten ersetzen, die Adressen über `ANTHROPIC_API_BASE`, `MAILTRAP_API_BASE`, `KEEP_AUTH_URL`
  und `KEEP_CHANGES_URL` umbiegen. Kurze Fantasie-Schlüssel gelten als Platzhalter (Mindestlängen in `lib/keys.js`).
- Mit Playwright Screenshots in Handy-Größe (390×844, `isMobile`, `hasTouch`) und am Desktop machen
  und anschauen.
- Echte Geräte und echte Dienste kann nur Holger prüfen. Das immer dazusagen.

## Offene Ideen (nur auf Wunsch)

- Kurzbefehl fürs iPhone: Diktat über einer anderen App (z. B. Rezept) oder Text aus dem
  Teilen-Menü an WoopieTodo schicken. Braucht einen eigenen Eingang mit Geheimschlüssel.
- Ansicht fürs Küchen-Tablet.
- Reihenfolge der Abteilungen je Laden anpassbar.
- Mail-Eingang: prüfen, ob PDF-Anhänge aus Apple-Mail-Weiterleitungen jetzt ankommen
  (Diagnose-Zeile „Mailtrap: …“ unter „Zuletzt zugeordnet“).
