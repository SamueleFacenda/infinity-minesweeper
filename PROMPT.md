Infinite minesweeper, generazione a chunk con seam fissa a larghezza 2.
Parametri: dimensione lato chunk (default 14), probabilità di mina (generata da distribuzione normale con tetto massimo).
La seam è il perimetro dei chunk, quindi una griglia di celle spessa 2 e che lascia dei buchi per i chunk.
la seam è generata in modo assolutamente casuale basata sul seed di gioco, vanno rigenerati i segmenti che non hanno almeno una gate
per lato e per direzione:
una gate è una serie di celle numero (non mina) che se un lato della seam viene scoperto sono deducibili senza necessità di altre informazioni,
sempre nella forma di una T (dalle mie intuizioni):

*N
NN
*N

dove * può essere qualunque cosa e N è un numero (non mina).
Ovviamente sono ammesse anche forme allungate, ad esempio:

*N
NN
NN
NN
*N

In ogni caso, deve valere che in

*1
1N
NN
2N
*2

almeno una cella tra i due "1" e una tra i due "2" deve essere mina.
Esempio, data queste seam:

**
*N
NN
*N
**

Se scopro tutto il chunk di sinistra (compreso il suo lato della seam) sono sicuro di poter scoprire anche le altre celle N.
Le gate sono quindi direzionate e di lunghezza variabile, ogni segmento della griglia seam deve avere almeno una gate per direzione.
è l'unico contrains alla generazione della seam, che altrimenti segue la stessa distrubuzione di mine casuale (dettata dalla difficoltà).

## Generazione dei chunk

A parte il primo chunk, approfondito dopo, la generazione di un nuovo chunk funziona così:
viene scelto un salt per il seed che viene usato per posizionare le mine nel chunk candidato, il chunk viene validato e
approvato oppure scartato, nel qual caso va generato un nuovo salt e si continua finchè non viene generato un chunk valido.

Un chunk per essere valido deve:
permettere di essere completamente risolvibile a partire dalle gate in ingresso:

- tutte le celle, comprese quelle del primo spessore della seam, devono poter essere dedotte, non usando informazioni contenute in altri chunk
  ma al massimo nel secondo spessore della seam.
- "a partire dalle gate in ingresso" vuol dire che assumo che tutte le celle di una gate (entrambi i livelli) abbiano un valore noto
- se il chunk adiancente da un lato non è stato ancora definito allora considero tutte le gate in ingresso da quel lato
- se il chunk adiacente da un lato è già stato definito allora considero soltanto le gate in ingresso da quel lato che sono raggiungibili
  in modo parziale da quel chunk (definito dopo)
  permettere di scoprire in modo parziale:
- almeno una gate in uscita per ogni lato il cui chunk adiancente non è definito
- tutte le gate necessarie in uscita per ogni lato il cui chunk adiacente è definito: una volta scoperto quali sono quelle scopribili controllo
  se il chunk adiacente è risolvibile anche soltanto con quelle gate in ingresso lì. Se un chunk senza una gate in ingresso
  non è completamente risolvibile allora la gate è necessaria, altrimenti può non essere risolta parzialmente.
  scoperta parziale: per ogni gate in ingresso, controllo quali gate in uscita sono scopribili ammettendo soltanto quella lì scoperta (non tutte come per la risoluzione totale),
  e così facendo creo dei collegamenti: una gate in ingresso porta a qualche gate in uscita, e ho dei requisiti:
- per ogni lato con chunk adiacente sconosciuto, è necessario che ci sia almeno una gate in uscita scopribile parzialmente ad un gate
  in ingresso da lato diverso
- per ogni lato con chunk adiacente conosciuto, non ho questi requisiti ma deve essere passata la validazione del grafo delle scoperte parziali, definito a breve

rappresentando ogni gate come un nodo, costruisco un grafo direzionato, dove un collegamento vuol dire che una certa gate se scoperta e usata
in ingresso porta alla scoperta di un'altra gate. Ci possono essere più casi:
tutte le source sono o la source del primo click (vedi dopo la generazione del primo chunk) oppure gate in ingresso da lati il cui
adiacente non è stato ancora definito. è ok, lo schema è risolvibile.
ci sono source che sono gate in uscita dal chunk corrente (o altri chunk definiti?), che quindi non riesce a definirle. Controllo se anche senza queste gate
i chunk attraversati dalla porzione di grafo originata da queste gate "indefinibili" sono completamente risolvibili senza
quelle gate in ingresso. Questo controllo è simile a quello sopra in cui controllo di avere abbastanza gate collegate in output per
risolvere i chunk adiacenti, ma a cascata.

per la generazione del primo chunk (primo click) si procede in modo analogo fatta eccezione del fatto che viene posizionata
una gate in ingresso artificiosa al suo interno, sotto forma di area 3x3 di celle numero con valore 0 (o qualche altra forma più casuale).
Ne va tenuto presenta allo stesso modo delle altre gate.

## Note

Comunque, l'architettura qui non è perfetta e va validata, vale la pena tenere conto di:

- tenera traccia delle gate, quali sono necessarie e quali vengono scoperte non necessarie, quali risolvibili parzialmente etc. con
  tutto il grafo direzionato delle dipendenze delle risoluzioni parziali
- possono essere condotte più validazioni in parallelo, comunque sceglierei il chunk valido con più gate parziali in uscita (o qualche parametro simile)
- si può provare a giocare con le dimensioni del chunk
- va progettato lo scheduling della generazione dei chunk, più lazy oppure no, area più larga, anche vicini diagonali etc.
- è sicuro che esiste un chunk valido, prima o poi viene trovato per qualunque seam, basti pensare al caso del chunk senza mine,
  difficile ma sempre possibile.

importante è la parallelizzazione, possono essere esplorate anche parallelizzazioni su più chunk ma la vado dura.
Il sistema va comunque validato, temo che agli angoli dei chunk sia difficile garantire la risoluzione.
Da esplorare le gate diagonali, tra chunk adiacenti in diagonale, potenzialmente utili per aumentare il numero di chunk accettati,
potenzialmente introdotte artificialmente (e.g. settare sempre le intersezioni della griglia come non mine) se questo algorimo non
fosse efficace.

Alcuni esempi per fare chiarezza:

una porzione di griglia (solo seam) con chunk di lato 3 per semplicità

0110010100010101100100
1010010100010010101011
01___01___11___10___11
11___11___10___00___01
00___00___11___10___00
1010001010110101000101
1110101110111001110110
01___01___11___10___11
11___11___10___00___01
00___00___11___10___00
1010001010110101000101
1110101110111001110110
01___01___11___10___11
11___11___10___00___01
00___00___11___10___00
1010001010110101000101
1110101110111001110110
