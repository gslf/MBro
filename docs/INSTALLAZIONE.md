# Installare MBro

Nella pagina [Releases di MBro](https://github.com/gslf/MBro/releases) apri
la sezione **Assets** della versione desiderata. Scegli il file per il tuo
computer. Gli archivi **Source code** contengono il codice sorgente.

MBro include l’editor e i caratteri per il ricamo. Una volta installato funziona
anche senza connessione a Internet. Non serve installare Node.js.

| Sistema | File da scegliere | Come avviare MBro |
| --- | --- | --- |
| Windows a 64 bit (x64) | `.exe` | Fai doppio clic sul file e attendi l’installazione. Troverai MBro nel menu Start. |
| macOS, Apple Silicon e Intel | `.dmg` universale | Apri il file, trascina MBro in Applicazioni ed espelli il disco. Apri MBro da Applicazioni. |
| Ubuntu o Debian a 64 bit (amd64) | `.deb` | Apri il pacchetto con il gestore software e scegli **Installa**. Cerca MBro nel menu delle applicazioni. |
| Altre distribuzioni Linux a 64 bit (x86_64) | `.AppImage` | Sposta il file in una cartella dove vuoi conservarlo. In **Proprietà → Permessi** consenti l’esecuzione come programma, poi fai doppio clic. |

Le build di prova non hanno una firma verificata dell’editore. Windows può
mostrare un avviso e macOS può bloccare l’apertura. Controlla la provenienza
del file e le note della versione prima di installarlo.

## Aggiornamenti

MBro controlla le release stabili di GitHub all’avvio e ogni sei ore. Per
avviare un controllo scegli **Help → Check for updates**. Trovi la versione
installata in **Help → About MBro**. Il controllo non invia i progetti a GitHub.
Se sei offline puoi continuare a lavorare.

Il download avviene in background. Salva il progetto prima di uscire.

- Su Windows e Linux l’aggiornamento si installa alla chiusura. Con il pacchetto
  Debian il sistema può chiedere la password. Conserva l’AppImage in una
  cartella in cui hai il permesso di scrivere.
- Su macOS, con la firma ad hoc della versione 0.1.0, scegli **Show in Finder**,
  estrai lo ZIP scaricato, chiudi MBro e sostituisci l’app in Applicazioni.

## Recuperare un progetto dal browser

1. Nel browser apri MBro e scegli **File → Save project (.mbro)**.
2. Avvia l’app desktop e trascina il file `.mbro` nella finestra.
3. Per conservare una copia completa, scegli **File → Save project (.mbro)**
   e indica la cartella di destinazione.

L’app e il browser hanno salvataggi automatici separati. Conserva i file
`.mbro` anche dopo aver esportato i file per la macchina da ricamo.
