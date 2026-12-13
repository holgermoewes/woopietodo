# WoopieTodo – Version 0.2

Gemeinsame To-do-Liste für Wookie und Püppi. Läuft auf dem Küchen-Tablet, am Computer und auf den Handys.

## Was die App kann

- **Einfach losreden:** Viele Dinge in einem Rutsch erzählen (Brain-Dump). Mit **Pause** und **Weiter**, dann **Senden**. Die App macht einzelne Aufgaben daraus und erkennt Fristen wie „bis Freitag“.
- **Tippen:** Die rechte Hälfte des großen Knopfs öffnet das Textfeld.
- **Nichts geht verloren:** Jede Aufnahme wird im Original gespeichert. Klappt die Erkennung nicht, steht „Sprachnachricht anhören“ auf der Liste.
- **Kompakte Liste:** Antippen klappt Details auf, „Ändern“ öffnet Titel, Frist (Heute, Morgen, Wochenende, Nächste Woche, Datum), wer sich kümmert, Unterlagen, Notiz und Löschen.
- **Erledigt:** Kästchen antippen, kurzer Ton und Konfetti, die Aufgabe verschwindet. Erledigtes bleibt 7 Tage sichtbar und lässt sich wieder öffnen.
- **Unterlagen:** Screenshot hochladen oder Mail an die eigene Weiterleitungsadresse schicken. Die App liest den QR-Code aus, hängt ihn an die passende Aufgabe oder legt eine neue an. „Andere Aufgabe“ korrigiert die Zuordnung.
- **QR-Code groß anzeigen** zum Scannen an der Packstation.
- **Bildschirm anlassen** für das Küchen-Tablet.
- **Beispielaufgaben** beim ersten Start, die die Bedienung erklären.

## Einstellungen bei Render (Environment)

| Name | Wofür | Pflicht |
|---|---|---|
| `APP_PASSWORD` | Haushalts-Passwort zum Anmelden | ja |
| `SESSION_SECRET` | erzeugt Render automatisch | ja |
| `USERS` | Namen, Standard `Wookie,Püppi` | nein |
| `OPENAI_API_KEY` | Spracherkennung (Whisper) | für Sprache |
| `ANTHROPIC_API_KEY` | Claude: Brain-Dump zerlegen, Unterlagen zuordnen | empfohlen |
| `MAILTRAP_API_TOKEN` | Mail-Eingang, richtet sich beim Start selbst ein | für Mails |
| `ALLOWED_SENDERS` | eure Mailadressen, kommagetrennt; Mails von anderen werden ignoriert | empfohlen |
| `SENDER_NAMES` | wer welche Adresse hat, z. B. `holger@gmx.de=Wookie,loreen@icloud.com=Püppi` | nein |

Ein Platzhalter wie `-` zählt als „nicht gesetzt“.

## Daten

Alles liegt auf der dauerhaften Festplatte bei Render unter `/var/data`:
`db.json` (Aufgaben), `audio/` (Aufnahmen), `files/` (Unterlagen), `backups/` (tägliche Kopie, 14 Tage).

## Lokal starten (optional)

```
npm install
APP_PASSWORD=test npm start
```
Dann http://localhost:3000 öffnen.
