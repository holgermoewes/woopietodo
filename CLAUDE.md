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
- **Übersicht „So hängt WoopieTodo zusammen“** (seit 19.12.2026, Holger: „ab sofort immer aktuell halten“):
  Artifact „WoopieTodo Aufbau“, https://claude.ai/artifact/Bx78bvsnf2LBTu7fC41DeH (Slug 58ad1286-097a-4f4d-b167-79dc0c692fb2),
  Quelle `docs/aufbau.html`. Für Laien geschrieben, ohne Technik-Jargon. Bei **jeder** Version prüfen und nachziehen:
  Versionsnummer und Datum oben, neue Helfer oder Abläufe, Tabelle „Wenn etwas ausfällt“, Schlüssel (nur Namen, nie Werte),
  Liste „Zuletzt neu“. Dann mit publish_files (slug, base_version von get_artifact) aktualisieren. Das alte Canvas-Blatt
  „Aufbau.dc.html“ aus v1 ist überholt.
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
  `eintraege_speichern` (`lib/ai.js`). Jede Aufgabe hat dort `titel`, `frist` und `notiz`,
  dazu gibt es die Listen `einkauf` und `merken`. OpenAI Whisper für Spracherkennung. Ohne Schlüssel gibt es
  einfache Ersatzwege, die App läuft dann weiter.
- Mail-Eingang: Mailtrap Inbound (`lib/mailtrap.js`), Webhook und Abruf alle 2 Minuten. Die Originalmail
  (`raw_message_url`) wird selbst mit mailparser zerlegt, die Anhangsliste von Mailtrap ist nur der
  Ersatzweg. Kein Zugriff auf echte Postfächer: Holger will das ausdrücklich nicht.
- Unterlagen (`lib/docs.js`): QR-Suche mit jsQR und sharp. PDFs werden mit pdfjs-dist und
  @napi-rs/canvas gezeichnet (`lib/pdf.js`), weil sharp keine PDFs lesen kann.
- Regel für Mail-Anhänge (Holger, seit 0.5.4): Hat die Mail ein PDF, hängt nur das PDF an der Aufgabe (plus Mailtext).
  Ohne PDF wird die Mail nach einem QR-Code durchsucht und nur das Bild mit QR-Code angehängt. Bilder aus dem
  Mailtext ohne QR (Logos, Produktfotos) kommen dann nicht mit, echte Bild-Anhänge schon.
  Gesucht wird in eingebetteten Bildern (cid), in `data:`-Bildern, `<img src/srcset>`, `background="…"` und
  CSS-Hintergründen (`mailImageSources`, `qrFromMailImages` in `lib/mailtrap.js`). Bilder mit QR-Hinweis im Tag zuerst,
  höchstens 25, je 5 parallel, 45 s gesamt. Abruf mit Safari-Kennung (Händler-Server lehnen sonst mit 403 ab),
  `application/octet-stream` wird über die Bytes erkannt, http und https erlaubt. SVG/AVIF werden als PNG gespeichert
  (SVG aus fremden Mails könnte Skripte enthalten). Die Diagnose-Zeile zählt jeden Fehlschlag mit Grund und Server
  („Bilder: 13 im Mailtext, 9 geladen, 4× HTTP 403, von …“). Auslöser war eine Suitsupply-Mail: 0 Anhänge,
  „9 Bilder geprüft, kein QR-Code“. Mit 0.5.4 hat Holger sie erneut weitergeleitet: QR-Code kommt jetzt an
  (bestätigt am 18.12.2026). Welche der Änderungen den Ausschlag gab, ist nicht festgehalten.
- Google Keep (`lib/keep.js`): inoffizielle Anmeldung wie die Android-Keep-App, mit einem
  **Hilfskonto**, mit dem nur die „Einkaufsliste“ geteilt ist. Neue Einträge landen jede Minute
  in der Einkaufsliste und werden in Keep abgehakt. Die Anmeldung bei `android.clients.google.com`
  muss über `node:https` laufen (Google lehnt ALPN ab, also kein `fetch`).
- Google Kalender (seit 0.6.0, `lib/gcal.js`): Jede offene Aufgabe mit Frist ist ein ganztägiger Termin
  im gemeinsamen Kalender „WoopieTodo“ (Holger angelegt, für Loreen freigegeben). Frist ändern verschiebt den Termin,
  erledigt, gelöscht oder Frist entfernt löscht ihn. Aufgaben aus Mails zählen mit, Beispiel-Aufgaben nicht. Titel = Aufgabe,
  Beschreibung = wer übernimmt, Notiz, Link zur App. Termine blockieren keine Zeit (`transparent`).
  Zugang über ein **Dienstkonto** (Google-Cloud-Projekt „WoopieTodo“, Calendar API aktiviert), dem nur dieser Kalender
  freigegeben ist („Änderungen an Terminen vornehmen“), wie das Keep-Hilfskonto. Render: `GOOGLE_CALENDAR_ID`
  (…@group.calendar.google.com) und `GOOGLE_SERVICE_ACCOUNT_JSON` (kompletter Inhalt der Schlüssel-Datei).
  Abgleich statt Einzelaufrufe: `db.settings.gcal.events` merkt je Aufgabe einen Fingerabdruck; abgeglichen wird
  2 s nach jedem `save()` (`onSave` in `lib/store.js`) und alle 5 Minuten. Termin-Kennung = `todo` + sha1 der Aufgaben-ID
  (Google erlaubt nur 0–9 und a–v, also kein „w“), dadurch nie doppelt; PUT, bei 404 POST, bei 409 wieder PUT.
  Fehler stehen übersetzt im Hinweis oben und im Menü („Google Kalender verbunden · n Termine“).
  In der Google-Kalender-Oberfläche heißt die Freigabe inzwischen „Geteilt mit“ (nicht „Für bestimmte Personen freigeben“),
  der Kalender steht unter „Meine Kalender“.
  Seit 0.6.1 verzeiht `GOOGLE_CALENDAR_ID` Kopierfehler (Anführungszeichen, Leerzeichen, ganzer Einbetten- oder iCal-Link,
  `%40`), und die Meldung „Kalender nicht gefunden“ nennt die ID, die die App benutzt. Google antwortet mit 404 sowohl bei
  falscher ID als auch bei fehlender Freigabe für das Dienstkonto. Erste Einrichtung (19.12.2026) endete mit dieser 404. Nach Korrektur von ID und Freigabe läuft es (bestätigt am 19.12.2026: Termine kommen ganztägig, mit „… übernimmt“ in der Beschreibung).
- Notizen beim Einsprechen (seit 0.4.13): Signalwörter „Notiz“, „Info dazu“, „Hinweis“, „Anmerkung“
  hängen alles danach an die Aufgabe direkt davor. Claude erkennt Zusätze (wie, womit, wo, für wen)
  auch ohne Signalwort. Im Zweifel lieber eine eigene Aufgabe als etwas verschlucken. Das einfache
  Zerlegen ohne KI (`fallbackSplit`) versteht nur die Signalwörter, auch wenn das Diktat nach dem
  Signalwort einen Punkt setzt („…, Notiz. Rotes Band …“). „Hinweisschild“ zählt nicht als Signalwort.
  Die Notiz steht wie gewohnt auf der Karte, die Übersicht nach dem Einsprechen zeigt sie nicht.
- Getippte Aufgaben (seit 0.8.6, Holger: „genauso wie geschrieben übernommen“): Im Reiter „Aufgaben“ wird jede Zeile
  wörtlich eine Aufgabe (`createTypedTasks` in `lib/pipeline.js`, Eingabe hat `verbatim:true`), sofort und ohne KI. Kein Zerlegen an
  Komma/„und“, keine Notiz, kein Einkauf, nichts Gemerktes. Claude sucht danach nur das Datum (`findDueDates`, Tool
  `fristen_speichern`) und gibt nie Text zurück, kann ihn also nicht ändern. Über 200 Zeichen: Titel gekürzt, ganzer Text in der Notiz.
  Eingesprochenes läuft weiter über `splitTasks`. Im Reiter „Einkauf“ Getipptes auch (`list:'shop'`, Produkte in Abteilungen); eine Aufgabe
  darin soll Claude laut Anweisung wörtlich lassen, das ist aber nicht erzwungen. Projekte unverändert (`projectInput`).
- „Irgendwann“ (eine eingeklappte Gruppe für Aufgaben ohne Eile) gab es nur in 0.5.0. Holger hat es in 0.5.1
  wieder verworfen: Es bleibt bei der normalen Liste, Aufgaben haben einen Termin oder eben nicht. Nicht wieder
  vorschlagen. Beim Start entfernt der Server die alten Felder `someday`/`somedayAt`.
- Stern und „Aktuell“ (seit 0.5.2): Rechts auf jeder offenen Karte ein Stern (`.star-btn`), direkt antippbar.
  `PATCH /api/tasks/:id {starred}` setzt `starredAt` (bleibt beim erneuten Setzen erhalten). Markierte Aufgaben stehen
  ganz oben in der Gruppe „Aktuell“ (rotes Sternchen vor der Überschrift; die Karte selbst sieht aus wie jede andere:
  den zarten roten Rand `.pinned` hat Holger in 0.8.3 entfernt, „gefällt mir nicht“, nicht wieder einführen),
  sortiert nach `starredAt`, und fehlen dafür in „Mit Termin“/„Alles andere“. Ohne Stern gibt es die Gruppe nicht.
  Der Stern gilt für beide Nutzer. Umschalten passiert sofort im Browser, dann Abgleich mit dem Server.
  „Aktuell“ scrollt mit, klebt nicht oben (Holger hat das so gelassen).
- Sortierung nach Person (seit 0.5.3): In „Aktuell“ und „Alles andere“ stehen zuerst die Aufgaben, die Wookie
  übernimmt, dann Püppi, dann keiner (Reihenfolge wie `state.users`, `whoRank` in `public/app.js`). Innerhalb bleibt
  die bisherige Sortierung (Stern-Zeitpunkt bzw. neueste zuerst). „Mit Termin“ bleibt bewusst nur nach Frist sortiert.
  Ohne Zwischenüberschriften. Entwurf im Canvas: „Wer übernimmt A–C“.
- Gemerkt (seit 0.5.0): Reine Infos ohne etwas zu tun („Oma wünscht sich einen Fotokalender“) speichert Claude in
  `db.memos`, nicht als Aufgabe. Sie sind auf der Startseite unsichtbar, erscheinen in der Übersicht nach dem
  Einsprechen unter „Gemerkt“ und im Menü unter „Alles Gemerkte“ (mit „Zur Aufgabe“ und „Löschen“).
  Holger hat bewusst gegen einen eigenen Notizen-Reiter entschieden (Entwürfe A–C im Canvas): Die Grenze
  Aufgabe/Notiz ist unscharf, ein Reiter mehr wird zum Notizfriedhof.
- Frag die App (seit 0.5.0, `lib/ask.js`): Lupe oben neben dem Profilbild öffnet ein Fenster (gleiche Animation und
  Abdunkelung wie „Unterlagen“, `body.show-ask`). `POST /api/ask` schickt alle Einträge (Gemerktes, Aufgaben auch
  erledigte mit Notiz und Unterlagen, Eingesprochenes; neueste zuerst, höchstens 60.000 Zeichen) mit Kennungen e1, e2 …
  an Claude (Tool `antwort_geben`: `antwort`, `quellen`, `aufgabe`). Angezeigt werden Antwort, „Woher ich das weiß“
  mit Zitat, Person und Datum, und auf Wunsch ein Knopf „Aufgabe: …“. Ohne Claude einfache Wortsuche.
  Fragen per Sprache: `POST /api/transcribe` wandelt nur um, trägt nichts ein; das Mikrofon wird sofort freigegeben.
- Projekte (seit 0.8.0, `lib/projects.js`, Entwurf A „Karten“ im Canvas): dritter Reiter für Listen, die immer wiederkommen
  (Beispiel „Fahrt in die Heimat“). Erst eine Übersicht als Karten mit Fortschritt („4 von 14 erledigt“), unten „Neues Projekt“;
  antippen öffnet das Projekt, Pfeil links oder nochmal auf den Reiter tippen geht zurück. Gespeichert in `db.projects`
  (Einträge `{id,title,room,done,…}`), die App merkt sich das offene Projekt je Gerät (`wt-proj`).
  Im Projekt nur Kästchen und Text: kein Datum, keine Person, kein Stern, kein Tusch. Einträge stehen nach Räumen
  (`ROOMS`: Schlafzimmer, Kinderzimmer, Bad, Küche, Wohnzimmer, Arbeitszimmer, Flur, Keller, Auto, Vor der Abfahrt; eigene Gruppen
  dazwischen, „Sonstiges“ und „Vor der Abfahrt“ zuletzt). Ein fertiger Raum klappt zu („alles erledigt“), antippen klappt auf.
  Abhaken läuft über die Offline-Warteschlange (Aktion `pcheck`, `applyOpTo`). Lange drücken ändert Text oder Raum, oder löscht.
  „Alles wieder auf offen stellen“ (`POST /api/projects/:id/reset`). „…“ oben rechts: umbenennen oder löschen.
  Einfach losreden im offenen Projekt geht an `/api/projects/:id/input` bzw. `/audio`, nicht an den normalen Eingang.
  Claude (`projectInput` in `lib/ai.js`, Tool `projekt_eintraege`) entscheidet „einzeln“ (sofort eintragen) oder „thema“
  (Fenster „Vorschlag für …“ mit „Daran hat die App gedacht“, alles vorausgewählt, abwählbar, „n Sachen übernehmen“; nur, was fehlt).
  Holger: Vorschläge allgemein halten, **keine erfundenen Mengen** („Wechselkleidung für …“, nicht „3×“), Kinder beim Namen nennen.
  Ohne Claude: einzelne Sachen werden an Komma/„und“ zerlegt und per Stichwort einem Raum zugeordnet; ein Thema gibt eine Meldung.
  Der Haushalt (wer dazugehört, Alter der Kinder, Auto) steht **nur in der App**: Menü „Unsere Familie“, `PUT /api/household`,
  `db.settings.household`, gilt für beide. Das Repo ist öffentlich, deshalb keine Namen oder Alter der Kinder in Code, Commits
  oder dieser Datei. Am besten mit Geburtsmonat eintragen, dann rechnet Claude das Alter selbst.
- Einkaufsliste (`lib/shop.js`): 13 Abteilungen in Supermarkt-Reihenfolge, Stichwortlisten,
  gelernte Abteilungen, Mengen getrennt vom Produkt, Duplikate zusammengelegt.
- Oberfläche: `public/app.js` ist Vanilla-JS. Helfer `h()` baut Elemente, `fill()` füllt sie
  (filtert null/false, sonst steht „null“ als Text da), `api()` holt Daten. `api()` markiert
  Netzwerkfehler mit `{network:true}` und bricht nach 12 s ab, bei Uploads nach 180 s.
- Himmel nach Tageszeit (seit 0.7.0, Entwurf C „Alles mit Wetter“ im Canvas, auf Basis von B „Zart“): Der Hintergrund
  folgt dem Sonnenstand in Ingolstadt (48,7665° N, 11,4258° O): Nacht mit Sternen, Dämmerung, Sonnenaufgang, Mittagsblau,
  Abendrot. Dazu Sonnenschein, der mit dem Sonnenstand wandert (Winter tief, Sommer hoch), Mond in echter Phase,
  Jahreszeiten-Tönung, Schleierwolken und Wetter (sonnig, wolkig, bedeckt, Regen, Schnee).
  `public/sky.js` rechnet alles im Browser aus der Uhrzeit (NOAA-Näherung, Zeitzone Europe/Berlin), läuft also offline.
  Farben und Phasen: `PHASES`, `SEASON_TINT`, `WEATHER` (gleiche Werte wie im Canvas-Entwurf `Himmel-C-Wetter.dc.html`).
  Das Element `#sky` liegt fest hinter allem (`z-index:-1`), sichtbar nur mit `body.sky`; `body::before` (Petrol zart) ist
  dann versteckt. Schrift auf dem Hintergrund (Begrüßung, Gruppen-Überschriften, Reiter, Hinweise) bekommt je nach Kontrast
  an ihrer Bildschirmhöhe dunkel `#2C3440` oder hell `#F5F2EA` als Inline-`color` (Listen `STRONG`/`SOFTER`; neu an die
  Seite gesetzte Texte dort eintragen). Neu berechnet bei Scrollen, Größe, DOM-Änderungen und jede Minute.
  `theme-color` folgt der oberen Himmelsfarbe. Reiter-Band und unteres Band (Handy) sind seit 0.7.1 durchsichtig (Holger: „setzt sich
  vom Hintergrund ab“); Milchglas (`.sky-glass`, `backdrop-filter`) nur, wenn Karten darunter liegen: oben, wenn das Band klebt,
  unten, solange die Seite weiter runter geht. Mit Himmel aus bleibt das alte helle Band. Regen 40 Tropfen am Handy (70 am Desktop), Schnee 30/46, nur
  `transform`-Animationen; bei „Bewegung reduzieren“ steht alles still, ohne Tropfen. Jeder Fehler im Himmel schaltet
  ihn ab (`safely`), dann gilt wieder Petrol zart.
  Wetter (`lib/weather.js`): Der Server fragt Open-Meteo alle 30 Minuten (ohne Schlüssel, fester Ort, nie der Standort
  der Handys), hält es nur im Speicher und liefert `weather:{kind}` mit `/api/state`. Älter als 3 Stunden oder nicht
  abrufbar: `kind:null`, der Himmel ist dann klar. Testen: `WEATHER_API_BASE` (Nachbau), `WEATHER_OFF=1` schaltet ab.
  Schalter im Menü „Himmel nach Tageszeit: an/aus“ (`#sky-toggle`, `aria-pressed`) **je Person**: `POST /api/prefs {sky}`,
  gespeichert in `db.settings.sky[Name]`, `/api/state` liefert `prefs.sky` (Standard an). Gilt auf allen Geräten der Person,
  der andere Nutzer bleibt unberührt.
- Begrüßung: Bis 0.6.1 stand immer „Guten Abend“, weil `Number("07 Uhr")` keine Zahl ergibt. Seit 0.7.0 `parseInt`.
- Offline: Warteschlange `wt-queue` in localStorage, optimistisches Abhaken. Der Service Worker
  holt erst aus dem Netz, dann aus dem Cache (5 s Zeitlimit).

## Design-Regeln (festgelegt, nicht ohne Rückfrage ändern)

- Schriften: **Young Serif** für Überschriften (immer Stärke 400), **DM Sans** für Text,
  Aufgaben-Titel in Stärke 500. Keine Schreibschrift.
- Farben: Rot `#C75A2E`, kleine rote Schrift `#A84A22`, Grün `#6E7A3F`.
  Hintergrund-Verlauf „Petrol zart“: `linear-gradient(180deg,#F5F2EA 0%,#E3E9E6 55%,#CCDADD 100%)`. Seit 0.7.0 nur,
  wenn „Himmel nach Tageszeit“ aus ist oder ausfällt; sonst der Himmel (Variante B „Zart“, nicht A „Kräftig“). Karten bleiben weiß.
- Aufgaben: jede eine eigene weiße Karte (8 px Abstand, leichter Schatten), Gruppen
  „Aktuell“ (mit Stern), „Mit Termin“ (nach Frist) und „Alles andere“ (neueste zuerst). Stern rechts: leer grau `#9AA0A6`, gesetzt rot `#C75A2E`.
- „… übernimmt“ auf der Karte (seit 0.5.3): Wookie grün (`#E5E8D5`, Schrift `#4E5A26`, Pfote), Püppi Rosé
  (`#F8E1E7`, Schrift `#9A3456`, Blume in Schriftfarbe). Farben in `public/icons.js` unter `pill`, `pillColors()`.
  Rosé ist Vorschlag A aus Rosé, Koralle, Pink. Holger hat „hochladen“ gesagt, ohne eine Farbe zu nennen.
  Koralle lag zu nah am roten Frist-Text.
- Tusch und Konfetti beim Erledigen bleiben.
- Einkauf: eigener Reiter mit Kacheln (3 Spalten), Name oben links mit automatisch kleinerer Schrift, Menge unten.
- Projekte: jede Sache eine kleine weiße Karte (44 px, 6 px Abstand), Raum-Überschriften in Young Serif. Auf dem Himmel bekommen
  „alles erledigt“ (grünes Feld wie Wookie) und „Alles wieder auf offen stellen“ (weißes Feld) einen eigenen Grund, sonst nachts unlesbar.
- Fenster (Unterlagen, Eingesprochenes, Frag die App, Vorschlag im Projekt) gleiten schnell von unten herein und wieder hinaus,
  mit derselben oben durchsichtigen Abdunkelung. Neue Fenster in dieselben CSS-Regeln aufnehmen (`.sheet`, `body.show-…`).
  „Aufgabe ändern“ (Handy) gleitet seit 0.7.2 genauso herein und hinaus (Holger). Es hängt in der Karte, deshalb eigene Regeln:
  Klasse `.enter` (Animation `editin`) beim Öffnen, `.leave` beim Schließen; `endEdit()` zeichnet erst nach 190 ms neu,
  in der Zeit bekommt ein neu gezeichnetes Formular gleich `.leave` (`editLeaving`). Am Desktop klappt es in der Karte weich auf.
- Karte auf- und zuklappen (seit 0.7.2, überarbeitet in 0.8.2): `expandCard()`/`collapseCard()` in `public/app.js` mit der
  Web-Animations-API. Animiert wird die **Höhe der ganzen Karte** (160 ms auf, 130 ms zu, beide weich auslaufend, damit es sofort
  losgeht; 0.8.2 hatte 220/170, Holger: „gut so, kann aber noch schneller sein“), die Details blenden ein bzw. aus. Gezeichnet wird nur diese eine Karte neu (`swapCard`/`replaceCard`), nicht die Seite.
  Beim Zuklappen wird die Endhöhe vorher an der fertigen zugeklappten Karte gemessen und der Titel gleich einzeilig gestellt.
  Holger fand 0.8.1 „ruckelig und langsam“. Gemessen: Das alte Zuklappen (130 ms, langsam startend) bewegte sich die ersten ~70 ms
  kaum und sprang im letzten Bild um 35 px, weil der offen zweizeilige Titel erst am Ende einzeilig wurde. Beim Aufklappen sprang der
  Titel zuerst. Während der Animation zeichnet die App nicht neu (`cardAnim` in `isBusy`). Bei „Bewegung reduzieren“ ohne Animation.
  `growIn()` bleibt für das Ändern-Formular am Desktop und für Räume in Projekten.
  Seit 0.8.1 (Holger): Zuklappen auch durch Tippen auf eine freie Stelle der offenen Karte (nicht auf Knöpfe, Links, Audio,
  „Mail lesen“; nicht, wenn Text markiert ist). „Ich übernehme das“, „Übernehmen“ und „Abgeben“ klappen die Karte selbst zu
  (Abgeben von Holger bestätigt), der Name steht sofort auf der Karte, gespeichert wird nach dem Zuklappen (`collapseCard(id, after)`).
  Seit 0.8.5 (Holger): Kästchen, Symbol und Stern bleiben beim Aufklappen genau stehen, auch wenn der Titel mehrzeilig wird
  (feste Abstände unter `.task.open .row` in `style.css`, passend zur Zeilenhöhe 52 px bzw. 55 px mit „… übernimmt“; ändert sich
  die Zeilenhöhe, dort nachziehen).
- Überfällige Aufgaben zeigen seit 0.8.5 nur „überfällig“, ohne Datum (Holger), sonst schiebt es „… übernimmt“ am Handy aus der Karte.
  Das Datum steht weiter unter „Ändern“.
- App-Symbol (seit 0.4.14, Vorschlag B „Petrol zart“ im Canvas): Hintergrund-Verlauf Petrol zart, weißes
  abgerundetes Quadrat mit rotem Häkchen `#C75A2E`. Dateien `public/icon.svg` (mit runden Ecken, für den Browser-Tab),
  `apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png` (eckig, ohne Transparenz).
- Abgelehnt, nicht wieder vorschlagen: Kategorie-Symbole, Farbpunkte, Kaufschriften wie Hillstown,
  eigener Notizen-Reiter, Gruppe „Irgendwann“, roter Rand um Aufgaben mit Stern.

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
- **Hineinzoomen beim Antippen:** Ist die Schrift in einem Eingabefeld kleiner als 16 px, zoomt das iPhone in die Seite und bleibt so.
  Jedes `input`, `select` und `textarea` braucht mindestens 16 px. Das Datumsfeld in „Aufgabe ändern“ hatte bis 0.8.3 nur 14 px.
- **„Aufgaben wirken größer“:** „Bildschirm anlassen“ im Menü (je Gerät in `wt-kitchen`) stellte bis 0.8.3 nebenbei auch Titel und
  Karten der Aufgaben größer. Das war die Ursache von Holgers Meldung am 29.12.2026. Seit 0.8.4 lässt der Schalter nur noch den
  Bildschirm an, die Schrift bleibt gleich (Holger). Nicht wieder koppeln.
- **Schriftgröße messen** erst nach `document.fonts.ready`, sonst misst man die Ersatzschrift.

## Testen

Im Repo gibt es keine Tests. Bisher wurde so geprüft:
- Server mit einem Testpasswort und eigenem `DATA_DIR` starten. Claude, Mailtrap und Keep durch kleine
  Nachbauten ersetzen, die Adressen über `ANTHROPIC_API_BASE`, `MAILTRAP_API_BASE`, `WEATHER_API_BASE`, `KEEP_AUTH_URL`
  und `KEEP_CHANGES_URL` umbiegen. Für den Kalender `GCAL_TOKEN_URL` und `GCAL_API_BASE` (Nachbau mit eigenem RSA-Schlüssel). Kurze Fantasie-Schlüssel gelten als Platzhalter (Mindestlängen in `lib/keys.js`).
- Mit Playwright Screenshots in Handy-Größe (390×844, `isMobile`, `hasTouch`) und am Desktop machen
  und anschauen. Für den Himmel die Uhr mit `ctx.clock.setFixedTime` stellen und das Wetter über `page.route('**/api/state')`.
- Echte Geräte und echte Dienste kann nur Holger prüfen. Das immer dazusagen.

## Offene Ideen (nur auf Wunsch)

- Kurzbefehl fürs iPhone: Diktat über einer anderen App (z. B. Rezept) oder Text aus dem
  Teilen-Menü an WoopieTodo schicken. Braucht einen eigenen Eingang mit Geheimschlüssel.
- Ansicht fürs Küchen-Tablet.
- Reihenfolge der Abteilungen je Laden anpassbar.
- Frag die App mit echten Daten prüfen: Antwortqualität, Kosten (eine Frage schickt bis zu 60.000 Zeichen an Claude).
- Mail-Eingang: prüfen, ob PDF-Anhänge aus Apple-Mail-Weiterleitungen jetzt ankommen
  (Diagnose-Zeile „Mailtrap: …“ unter „Zuletzt zugeordnet“).
