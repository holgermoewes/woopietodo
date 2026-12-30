# WoopieTodo – Version 0.4

Gemeinsame To-do-Liste und Einkaufsliste für Wookie und Püppi. Läuft auf dem Küchen-Tablet, am Computer und auf den Handys.

## Was die App kann

- **Zwei Reiter:** Aufgaben und Einkauf. Ein „+2“ am Reiter zeigt, was neu dazugekommen ist.
- **Einfach losreden:** Viele Dinge in einem Rutsch erzählen (Brain-Dump), Einkäufe und Aufgaben durcheinander. Mit **Pause** und **Weiter**, dann **Senden**. Die App sortiert alles in den richtigen Reiter, trennt Produkt und Menge („600 g Hühnchen“) und erkennt Fristen wie „bis Freitag“. Danach zeigt sie kurz, was wo gelandet ist.
- **Tippen:** Die rechte Hälfte des großen Knopfs öffnet das Textfeld. Bei den Aufgaben wird jede Zeile genau so übernommen, wie sie getippt ist.
- **Nichts geht verloren:** Jede Aufnahme wird im Original gespeichert. Klappt die Erkennung nicht, steht „Sprachnachricht anhören“ auf der Liste.
- **Kompakte Liste:** Antippen klappt Details auf, „Ändern“ öffnet Titel, Frist (Heute, Morgen, Wochenende, Nächste Woche, Datum), wer sich kümmert, Unterlagen, Notiz und Löschen.
- **Erledigt:** Kästchen antippen, kurzer Ton und Konfetti, die Aufgabe verschwindet. Erledigtes bleibt 7 Tage sichtbar und lässt sich wieder öffnen.
- **Unterlagen:** Screenshot hochladen oder Mail an die eigene Weiterleitungsadresse schicken. Die App liest den QR-Code aus, hängt ihn an die passende Aufgabe oder legt eine neue an. „Andere Aufgabe“ korrigiert die Zuordnung.
- **QR-Code groß anzeigen** zum Scannen an der Packstation.
- **Einkaufsliste als Kacheln:** sortiert wie im Supermarkt (Obst & Gemüse zuerst, Drogerie zuletzt). Antippen = Tusch, die Kachel wandert nach unten „in den Wagen“, die anderen rücken nach. Im Wagen antippen holt sie zurück. „Wagen leeren“ nach dem Einkauf.
- **Lange drücken** auf eine Kachel: Name, Menge, Abteilung ändern oder löschen. Eine geänderte Abteilung merkt sich die App.
- **Zuletzt gekauft:** Vorschläge zum Antippen für Dinge, die ihr oft kauft.
- **Ohne Netz:** Abhaken und Ändern klappt auch im Funkloch, die App holt es nach. Die App selbst startet auch offline.
- **Abgleich:** Was der andere einträgt, erscheint im Einkauf-Reiter nach wenigen Sekunden (gelb aufleuchtend).
- **Bildschirm anlassen** für das Küchen-Tablet. Im Einkauf-Reiter bleibt der Bildschirm automatisch an.
- **Umzug:** Alte Aufgaben wie „Einkaufen: Milch, Eier“ werden beim ersten Start von 0.3 in Kacheln umgewandelt.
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
`db.json` (Aufgaben und Einkaufsliste), `audio/` (Aufnahmen), `files/` (Unterlagen), `backups/` (tägliche Kopie, 14 Tage).

## Lokal starten (optional)

```
npm install
APP_PASSWORD=test npm start
```
Dann http://localhost:3000 öffnen.
