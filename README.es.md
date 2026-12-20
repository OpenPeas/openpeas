<p align="center"><img src=".github/assets/openpeas-icon.png" width="112" alt="Ícono de la app OpenPeas: dos chícharos lado a lado en un cuadro verde"></p>

<h1 align="center">OpenPeas</h1>

<p align="center"><strong>Tu asistente de IA ideal es la computadora que ya tienes.</strong></p>

<p align="center">Pon a trabajar tu computadora: tu clon de IA consigue clientes, cotiza el trabajo y lo termina. Tú cobras.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0 for the apps, AGPL-3.0 for the server" src="https://img.shields.io/badge/license-Apache--2.0%20%2B%20AGPL--3.0-blue"></a>
  <a href="https://github.com/OpenPeas/openpeas/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/OpenPeas/openpeas"></a>
  <img alt="Platforms: iOS, macOS" src="https://img.shields.io/badge/platforms-iOS%20%7C%20macOS-lightgrey">
  <a href="https://github.com/OpenPeas/openpeas/discussions"><img alt="GitHub Discussions" src="https://img.shields.io/github/discussions/OpenPeas/openpeas"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-Hans.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.fr.md">Français</a> · <strong>Español</strong></p>

<p align="center">
  <a href="https://openpeas.com/es/">Sitio web</a> ·
  <a href="#inicio-rápido">Descargar</a> ·
  <a href="docs/">Documentación</a> ·
  <a href="#usa-tu-propio-servidor">Servidor propio</a>
</p>

<p align="center"><a href="https://apps.apple.com/app/openpeas/id6842396885"><img src=".github/assets/app-store-es.svg" height="44" alt="Descargar en el App Store"></a>&nbsp;&nbsp;<a href="https://openpeas.com/es/download/"><img src=".github/assets/mac-download-es.svg" height="44" alt="Descargar OpenPeas para Mac"></a></p>

<p align="center"><img src=".github/assets/hero-clone-accept.gif" width="830" alt="Wendy escanea tu código y le pide a tu clon una página de pedidos para su panadería. El clon cotiza 1.620 $ según tu lista de precios y ella dice que adelante. Tocas Ver y Aceptar en tu teléfono, Claude Code empieza a construirla en tu Mac y el teléfono sigue el avance de 0/4 a 2/4"></p>

**OpenPeas es un clon de IA de código abierto que trabaja por ti y te hace ganar dinero. Quien te busca habla primero con tu clon: entiende qué necesita, cotiza según tu lista de precios y deja el trabajo listo. Tocas “Aceptar” en el teléfono y Claude Code se pone a trabajar en tu computadora. Desde el teléfono también manejas todas las ventanas de Claude Code de tu computadora (asignas tareas, sigues su avance y tomas decisiones), y tú y tus contactos pueden pasarse tareas entre ustedes.** OpenPeas es un producto independiente y no es de Anthropic.

OpenPeas tiene dos partes: una app para iPhone y una app para Mac. Claude Code se ejecuta en tu Mac, con tu propia cuenta; la app para Mac hace de puente entre el teléfono y tus ventanas de Claude Code (es decir, tus sesiones). Tus datos se quedan en tu computadora; no tienes que mudarlos a una computadora en la nube; el teléfono y el servidor solo transportan mensajes cifrados. La app del teléfono, la app para Mac, el plugin de Claude Code y el servidor son de código abierto, y también puedes montar tu propio servidor.

## Por qué OpenPeas

Tus archivos, tus apps, tus ideas y el trabajo que dejaste a medias ya están en tu computadora. OpenPeas te deja pasarle el trabajo directamente a la IA de esa computadora:

- **Te consigue trabajo.** Tu clon digital conoce tus costumbres, tu trabajo, tu negocio y tus precios. Cualquiera puede escribirle con un enlace, a cualquier hora: se presenta, entiende qué necesita la persona y cotiza según tu lista de precios (la cotización indica que está sujeta a tu confirmación). Tú decides qué se envía.
- **Tu computadora hace el trabajo.** Aceptas un encargo, o sacas el teléfono y dices qué quieres, y se abre una ventana de Claude Code en tu computadora para hacerlo. Una cosa o diez, todas a la vez.
- **Cuando hay que decidir, te encuentra.** Las solicitudes de permiso, las preguntas y los planes de todas las ventanas llegan a una sola lista en el teléfono. Respondes con un toque, sin revisar ventana por ventana.
- **Encargar trabajo a otras personas.** Chatea con tus contactos y encárgales una tarea. La IA de los dos participa: deja claro qué se necesita, la otra persona entrega el resultado y tú lo revisas punto por punto.

<p align="center"><img src=".github/assets/many-windows-one-list.gif" width="800" alt="Tres ventanas de Claude Code se detienen a preguntar algo distinto, y las tres preguntas llegan a la misma lista en el teléfono"></p>

> [!TIP]
> **Para quién es:** para freelancers, estudios y pequeños negocios que quieren que un clon de IA atienda a sus clientes y que su computadora haga el trabajo; y para quien quiere usar el Claude Code de su propia computadora como asistente de IA y seguir avanzando aunque se aleje de ella.
> **Para quién no:** si solo abres una sesión a la vez y quieres echarle un vistazo de vez en cuando, te basta con [Remote Control](https://code.claude.com/docs/en/remote-control), la función oficial de Anthropic, sin instalar otra app.

## Lo que puedes hacer desde el teléfono

Desde el teléfono puedes asignarle tareas a Claude Code, responder las solicitudes de permiso de cada ventana, ver en qué va cada tarea, ver qué conviene hacer hoy, y también chatear con tus contactos y encargarles trabajo. Todo esto también se puede hacer en la app para Mac, y los dos lados siempre muestran lo mismo: si respondes en uno, el otro se actualiza al instante.

### Asígnale una tarea a Claude Code desde el teléfono

Escribe en una frase qué hay que hacer y elige un proyecto. OpenPeas abre una ventana de Claude Code en tu computadora para hacerlo, de forma predeterminada en una rama aparte. Los modos son los mismos que los oficiales de Claude Code: **Auto**, **Manual**, **Accept edits**, **Plan** y **Bypass permissions**; de forma predeterminada se usa el último que elegiste, y puedes cambiarlo en cualquier momento después de empezar. También puedes elegir el modelo y el nivel de razonamiento de la tarea (al principio, los últimos que elegiste); la pantalla siempre muestra cuál se está usando. Una vez que empieza la tarea, puedes cambiarlos solo para ella desde sus detalles.

<p align="center"><img src=".github/assets/start-task-from-phone.gif" width="300" alt="Asignarle una tarea nueva a Claude Code desde el teléfono: proyecto tigers-carpool, modo Auto, escribes qué hacer, tocas enviar y la tarea empieza en la Mac"></p>

### Aprueba en una sola lista las solicitudes de permiso de todas las ventanas

Las solicitudes de permiso, las preguntas y los planes por aprobar de todas tus ventanas llegan a una sola lista: **Requiere acción**. Cada elemento dice de qué ventana viene y qué quiere hacer, con el comando completo. Tocas **Permitir** o **Denegar** y la ventana sigue trabajando; al mismo tiempo, el elemento desaparece también de la Mac. Cuando una ventana te espera, recibes una notificación en el teléfono que no muestra el contenido.

<p align="center"><img src=".github/assets/ask-and-plan.gif" width="300" alt="Responder desde el teléfono la pregunta de una ventana de Claude Code (60 por minuto para usuarios gratuitos) y la tarjeta se cierra; luego abrir el plan que escribió otra ventana y aprobarlo"></p>

### Ve de un vistazo en qué va cada tarea

Cada tarea muestra qué está haciendo, en qué paso va y qué archivos cambió. Si Claude pregunta si fusiona o publica una versión, puedes responder desde el teléfono. Deja una tarea larga corriendo por la noche y revisa el resultado en la mañana sin salir de la cama.

<p align="center"><img src=".github/assets/task-steps.gif" width="300" alt="La lista de pasos de una tarea en el teléfono: un paso se marca como hecho, empieza el siguiente y 2/5 pasa a 3/5"></p>

### Mira qué conviene hacer hoy

Al final de la pantalla de inicio están las sugerencias diarias: hasta 10, según tu trabajo reciente, con las 3 más importantes primero. Cada una explica por qué. Nada arranca hasta que tocas **Empezar**. Cada sugerencia también tiene **Más tarde** (la guarda en **Para más tarde**, donde se queda hasta que la atiendas) e **Ignorar**; si Claude no puede ayudar con alguna, en lugar de **Empezar** verás **Hecho**. Las sugerencias mejoran con el uso: lo que tocaste, el motivo que elijas si quieres (por ejemplo **No es correcto**) y lo que escribas en **Decirle a Claude** se le pasan a Claude la próxima vez que prepara sugerencias. Claude también anota algunos de **Tus hábitos**; puedes verlos y borrarlos en la configuración. [Cómo aprende de lo que le dices](https://openpeas.com/learn/make-claude-code-learn-from-feedback) (en inglés). Lo que te queda de los límites de 5 horas y de 7 días siempre está arriba en la pantalla de inicio.

<p align="center"><img src=".github/assets/today-start.gif" width="300" alt="Las sugerencias diarias al final de la pantalla de inicio del teléfono: tocas Empezar en la primera (averiguar por qué el pago se volvió 2.7 veces más lento), se abre una tarea nueva con el mensaje ya escrito y, al enviarlo, empieza a correr"></p>

### Responde desde la Dynamic Island y la pantalla bloqueada

Cuando algo necesita tu decisión, OpenPeas aparece en la Dynamic Island y en la pantalla bloqueada del iPhone. Mantén presionada la notificación y toca **Permitir** o **Denegar**, sin abrir la app. En la pantalla bloqueada solo se ve cuántas cosas esperan y el botón **Abrir**, no de qué se trata.

<p align="center"><img src=".github/assets/dynamic-island-allow.gif" width="300" alt="Fuera de la app, la Dynamic Island muestra 3 cosas pendientes; mantienes presionado para expandirla, tocas Permitir en la subida a TestFlight, quedan 2 y la siguiente es una pregunta"></p>

### Envía una captura de pantalla o detén una tarea

Puedes enviarle a una ventana fotos, capturas de pantalla, videos o cualquier archivo, de hasta 100 MB. A la ventana se le indica que solo puede verlos: no cambiarlos ni borrarlos. Toca **■ Detener** y la tarea se detiene en tu computadora, junto con sus comandos en segundo plano. Si no quieres escribir, toca el micrófono y habla; el texto aparece en el cuadro de mensaje para que lo revises antes de enviarlo.

<p align="center"><img src=".github/assets/send-screenshot-to-window.gif" width="300" alt="En la tarea del widget, envías desde el teléfono una captura: a las 6 p. m. el widget de la pantalla de inicio todavía muestra la cena de anoche. La captura llega a la Mac, Claude la mira y explica por qué no se actualizó a las 4 p. m."></p>

### Chatea con tus colegas y encárgales una tarea

Agrega a alguien con su correo o escaneando su código. Cuando la otra persona acepta, pueden chatear, enviarse fotos y archivos, y encargarse tareas. Dices en una frase lo que necesitas: la IA de tu propia computadora revisa el proyecto, te pregunta lo que no le quede claro y redacta el encargo, con una lista de qué cuenta como terminado; tú lo revisas antes de que se envíe. Cuando la otra persona toca **Aceptar**, el Claude Code de su Mac hace el trabajo, y tú revisas lo que entrega punto por punto. También puedes agregar un contacto a una tarea: escribe `@` y su nombre en el teléfono o en la ventana de terminal de Claude Code, y ese mensaje le llega a esa persona, no a Claude.

Los contactos están en el teléfono y en la Mac; los encargos se redactan y se hacen en la Mac.

<p align="center"><img src=".github/assets/contacts-entrust.gif" width="300" alt="En el chat con Jordan Reed, la IA de tu Mac redactó un encargo: ocultar en la lista del súper lo que ya hay en la alacena, con lo que debe cumplir para darse por terminado. Lo abres, lo revisas y se lo envías a Jordan; cuando Jordan lo entrega, lo revisas punto por punto, y tu IA ya verificó cada uno"></p>

### Deja que tu clon atienda a quien te busca

Comparte un enlace: `openpeas.com/u/` más el nombre que elijas. Quien lo abra puede escribirte desde el navegador, sin instalar ninguna app. Tu clon es la IA de tu Mac y responde según lo que le contaste. Primero te muestra la respuesta que preparó, y solo se envía cuando tocas **Enviar**. Quien te escribe sabe que está hablando con una IA, y tú puedes ver toda la conversación. Se configura en la Mac, en **Configuración** › **Tu clon**. Estas conversaciones en la web no van cifradas de extremo a extremo; [aquí te explicamos qué significa](#qué-ve-el-servidor-y-qué-no).

<p align="center"><img src=".github/assets/clone-reply.gif" width="300" alt="Alguien llega por tu enlace web y pregunta si el sitio puede estar listo el próximo fin de semana. Tu clon prepara una respuesta y solo se envía cuando tocas Enviar"></p>

### En la Mac: todas tus ventanas de Claude Code desde la barra de menús

OpenPeas vive en la barra de menús de la Mac. Cuando algo necesita tu decisión, el ícono muestra cuántas cosas esperan; haz clic y responde ahí mismo. En la ventana principal ves qué código cambió cada tarea y manejas toda la configuración. Mientras estás frente a la computadora, el teléfono no suena; solo te avisa cuando te alejas. Las notificaciones de la Mac solo muestran el nombre de la tarea, así que puedes compartir pantalla sin preocuparte.

<p align="center"><img src=".github/assets/mac-menu-bar.gif" width="800" alt="En la Mac aparece la notificación “Ship 2.4 to TestFlight needs you” y el ícono de OpenPeas en la barra de menús pasa a 3; abres la miniventana, haces clic en Permitir en la subida y queda en 2"></p>

<p align="center"><img src=".github/assets/mac-main-window.gif" width="800" alt="La ventana principal de OpenPeas en la Mac: haces clic en Permitir en la tarjeta de la izquierda y la terminal de Claude Code de esa tarea, a la derecha, sigue trabajando"></p>

**Ligero para tu Mac.** Con 23 ventanas de Claude Code abiertas y OpenPeas solo en la barra de menús, la interfaz casi no usa procesador (cerca de 0 %) y ocupa 22 MB de memoria, y el proceso en segundo plano usa alrededor de 2.6 % del procesador y 46 MB. Entre los dos solo viaja lo que cambió, las ventanas que no se ven dejan de actualizarse, y el contenido pesado, como las líneas que cambió una tarea, solo se lee al abrirlo. Las pruebas fijan límites de velocidad y de memoria: si un cambio hace a OpenPeas más lento o más pesado, las pruebas fallan.

Cada función explicada a detalle: [la página de funciones del sitio](https://openpeas.com/features/) (en inglés).

## Cómo funciona OpenPeas

OpenPeas conecta tu teléfono con las ventanas de Claude Code de tu computadora a través de un intermediario cifrado de extremo a extremo. Claude Code sigue ejecutándose en tu propia computadora, con tu propia cuenta. OpenPeas suma cuatro piezas a su alrededor, y cada una hace una sola cosa.

```mermaid
flowchart LR
    phone["Phone app<br/>iPhone · iPad"]
    relay["Relay<br/>MQTT over WebSocket<br/>ciphertext only"]
    core["OpenPeas for Mac<br/>Rust core<br/>book of record"]
    plugin["OpenPeas plugin<br/>loaded in every window"]
    cc["Claude Code windows<br/>desktop app or terminal"]

    phone <-->|end-to-end encrypted| relay
    relay <-->|outbound connection only| core
    core <-->|local socket| plugin
    plugin <--> cc
```

| Pieza | De qué se encarga | Qué nunca hace |
|---|---|---|
| **Ventanas de Claude Code** | Trabajan en tu computadora como siempre. | — |
| **Plugin** | Corre dentro de cada ventana de Claude Code. Informa qué está haciendo la ventana y le pasa tus respuestas. | No tiene claves y no responde por su cuenta. Si la app para Mac no contesta, se hace a un lado y Claude Code te pregunta en la computadora. |
| **App para Mac** | El registro principal: aquí se anotan todas las ventanas, tareas, tarjetas y ajustes. Se conecta al intermediario, cifra y descifra, y abre ventanas nuevas de Claude Code. El núcleo, escrito en Rust, corre en segundo plano; la interfaz, en Swift, dibuja la miniventana de la barra de menús y la ventana principal. | Nunca le envía al servidor nada que se pueda leer. |
| **Intermediario** | Lleva los mensajes cifrados entre el teléfono y la Mac, y entre tú y tus contactos; se encarga de las cuentas y las notificaciones push. | No lee esos mensajes. No tiene las claves. |
| **App del teléfono** | Muestra lo que le dice la app para Mac y le envía tus respuestas. Guarda tus chats con tus contactos. | Nunca decide nada por su cuenta sobre tus ventanas. |

**Cada cosa tiene un solo responsable.** La app para Mac lleva el registro, el plugin informa y ejecuta, el intermediario solo reenvía, y el teléfono solo muestra y envía. Si el teléfono y la Mac responden la misma tarjeta al mismo tiempo, vale la que llega primero al registro, y el otro lado muestra quién la resolvió.

**Los contactos son lo único que el teléfono guarda por su cuenta.** Cada mensaje entre personas se cifra por separado para cada dispositivo del destinatario y espera en un buzón del servidor hasta que lo recogen. Tu teléfono los envía y recibe por sí mismo y los guarda en una base de datos cifrada, aunque la Mac esté apagada. Redactar encargos, revisar lo que te entregan y que tu clon prepare respuestas sí necesitan la Mac, porque ahí es donde corre Claude.

**Qué pasa cuando tocas “Permitir” en el teléfono:**

```mermaid
sequenceDiagram
    autonumber
    participant P as Phone app
    participant R as Relay
    participant M as OpenPeas for Mac
    participant W as Claude Code window
    W->>M: Permission prompt (through the plugin)
    M->>R: Encrypted card
    R->>P: Encrypted card, plus a push with fixed text
    P->>P: Decrypt and show the card
    P->>R: Encrypted "Allow", with an ID and an expiry time
    R->>M: Forwarded unchanged
    M->>M: Decrypt, check it's not expired or a repeat, record it
    M->>W: Allow (through the plugin)
    M->>R: Encrypted update: card handled
    R->>P: The card disappears on the phone
```

**Tu código nunca sale de tu computadora.** El teléfono y el servidor solo transportan mensajes. Por eso mismo, la Mac tiene que estar encendida, sin entrar en reposo y conectada a internet para que el teléfono la encuentre. Mientras hay una tarea en curso, OpenPeas evita que la Mac entre en reposo (aunque si cierras la tapa, entra en reposo de todos modos).

Diseño completo: [docs/architecture.md](docs/architecture.md) (en inglés). Formato de los mensajes y vectores de prueba: [docs/protocol.md](docs/protocol.md) (en inglés). La versión para todo público: [Cómo funciona OpenPeas](https://openpeas.com/es/open-source#how-it-works).

## Seguridad y privacidad

OpenPeas cifra de extremo a extremo, nunca toca tus datos de inicio de sesión de Claude y nunca toma como aprobado algo que nadie respondió. Aprobar un comando desde el teléfono es ejecutarlo en tu computadora. Por eso OpenPeas sigue tres reglas: usar solo interfaces documentadas, dejarte a ti las decisiones importantes y que nadie pueda hacerse pasar por ti.

### Cifrado de extremo a extremo

<p align="center"><img src=".github/assets/end-to-end-encryption.gif" width="800" alt="Un mensaje se cifra en el teléfono, pasa por el servidor de OpenPeas como texto ilegible y solo se descifra al llegar a la Mac"></p>

- **Solo algoritmos estándar, nada inventado por nosotros:** X25519 para el intercambio de claves, con HKDF-SHA256 y AES-256-GCM. Cada dispositivo firma con Ed25519.
- **Las claves privadas nunca salen del dispositivo.** Se guardan en el llavero de iOS o de macOS y nunca pasan por el servidor.
- **El servidor no puede cambiar el cifrado.** El código que cifra viene instalado con la app; nunca se descarga del servidor. Para lo que se envía entre tus dispositivos, o entre tú y tus contactos, el servidor ni siquiera tiene código capaz de descifrarlo.
- **A prueba de repeticiones.** Cada comando lleva un identificador y una hora: se ejecuta como máximo una vez, y si venció, no se ejecuta.
- **Igual entre contactos.** Cada dispositivo tiene además otro juego de claves para hablar con otras personas. Tu cuenta firma la lista de tus dispositivos, así que tus contactos no aceptan un dispositivo agregado a tus espaldas. Cuando agregas a alguien escaneando su código, la app también verifica que el servidor no haya cambiado sus claves.

Código fuente: [`crates/crypto`](crates/crypto). El teléfono usa el mismo esquema en TypeScript, y los dos lados se verifican con los mismos vectores de prueba de [`docs/protocol/vectors/`](docs/protocol/vectors/).

### Vinculación y teléfonos nuevos

- **Escaneas y listo.** La Mac muestra un código QR que contiene su clave pública. Lo escaneas con la app del teléfono y esa Mac queda en tu cuenta. El código cambia cada 5 minutos. Al conectarse, la Mac muestra a qué cuenta quedó vinculada; si no es la tuya, haz clic en **No soy yo, desconectar**.
- **Aunque alguien consiga tu contraseña, no le sirve.** Cuando un teléfono nuevo inicia sesión en tu cuenta, no puede usar tu Mac hasta que haces clic en **Permitir** frente a la Mac. Antes, los dos muestran el mismo número de 6 dígitos para que lo verifiques. Esta opción se llama **Nuevos teléfonos con mi permiso** y viene activada.
- **Desde cualquier dispositivo puedes quitar los demás.** El teléfono que quitas se desconecta al instante.

<p align="center"><img src=".github/assets/new-phone-six-digit-check.gif" width="800" alt="Un teléfono nuevo inicia sesión, la Mac te pregunta si lo permites y los dos muestran el mismo número de 6 dígitos para que lo verifiques"></p>

> [!NOTE]
> **Dónde todavía tienes que confiar en el servidor.** El cifrado de extremo a extremo protege el contenido de los mensajes. Hay dos formas de vincular en las que la clave pública todavía viene del servidor: si desactivaste **Nuevos teléfonos con mi permiso**, o si al agregar una Mac nueva dejas marcados los demás teléfonos de tu cuenta. Una vez que un teléfono escaneó el código QR de una Mac, la clave pública de esa Mac ya no depende del servidor. Si no quieres confiar en nuestro servidor para nada, [monta el tuyo](#usa-tu-propio-servidor).

### Qué ve el servidor y qué no

| Lo que guarda el servidor | Lo que el servidor no puede ver |
|---|---|
| Tu correo de inicio de sesión (guardado cifrado) y cómo inicias sesión | Tu código y tus cambios |
| Qué dispositivos hay en tu cuenta y sus claves públicas | Los comandos que tus ventanas quieren ejecutar |
| Los tokens de dispositivo para las notificaciones push | Tus conversaciones con Claude |
| Los mensajes pendientes de entrega: cifrados, se borran al entregarse y se guardan 7 días como máximo | Las fotos y archivos que envías a una ventana |
| Cuándo iniciaste sesión, agregaste dispositivos o te conectaste | Tus sugerencias diarias y lo que opinas de ellas |
| Tu contraseña, solo como hash scrypt | Tu cuenta de Claude y tus datos de inicio de sesión |
| Quiénes son tus contactos, y cuándo y cuánto se comunican | Lo que tú y tus contactos escriben, envían y se encargan en la app, y el nombre y la foto que le muestras a cada uno |
| Si le elegiste una dirección pública a tu clon: ese nombre, el nombre que muestras, tu foto y tu presentación | Lo que tu clon sabe de ti y lo que recuerda de quienes te buscan; eso solo se queda en tu Mac |
| Las conversaciones en la web con tu clon y los archivos que ahí se envían, cifrados con claves que tiene el propio servidor | |

Las notificaciones push normales solo usan textos fijos, como “Te esperan: 2” o “Tienes un mensaje nuevo”. No incluyen nombres de proyectos, comandos ni nombres de archivos, y no se puede aprobar nada desde ellas.

> [!IMPORTANT]
> **Primera excepción: la Dynamic Island y la pantalla bloqueada.** Cuando la app no está abierta, solo se pueden actualizar con las notificaciones push de Apple. Por eso algunos textos cortos pasan sin cifrar por Apple y por nuestro servidor de notificaciones push: el nombre de la tarea, el de la computadora, una línea sobre lo que tienes que decidir y los primeros 60 caracteres, más o menos, del comando. Un comando que parece contener una contraseña, una clave o un token no se envía, ni un solo carácter. Los comandos completos, el código, los planes, las conversaciones y los archivos nunca van en una notificación. Puedes desactivarlo en la pestaña **Yo** de la app; si usas tu propio servidor, puedes desactivarlo para todos.

<p align="center"><img src=".github/assets/dynamic-island-what-is-shown.png" width="800" alt="La Dynamic Island expandida: a la izquierda, los textos cortos que pasan sin cifrar por Apple y por el servidor de notificaciones push; a la derecha, lo que nunca va en una notificación"></p>

> [!IMPORTANT]
> **Segunda excepción: el dictado por voz.** Cuando dictas en lugar de escribir, primero hay que convertir la grabación en texto, así que esta parte no va cifrada de extremo a extremo: nuestro servidor le pasa la grabación a Soniox, un servicio de reconocimiento de voz. Nuestro servidor solo tiene la grabación en memoria mientras se transcribe y nunca la escribe en disco ni en los registros; Soniox la borra en cuanto termina y no la usa para entrenar. La computadora solo recibe el texto, cifrado igual que si lo hubieras escrito. Si solo escribes, nada de esto ocurre. Con tu propio servidor puedes usar otro servicio o desactivar el dictado.

> [!IMPORTANT]
> **Tercera excepción: chatear con un clon en la web.** Un navegador no puede guardar claves como lo hace la app, así que estas conversaciones no van cifradas de extremo a extremo. El servidor las guarda cifradas, pero las claves las tiene él, así que puede leerlas. Así los dos pueden volver a abrir la conversación desde cualquier navegador. Lo mismo pasa con los archivos que se envían ahí. Si nunca eliges una dirección pública ni le escribes al clon de otra persona, esto no te afecta; los chats entre contactos en la app nunca pasan por aquí.

### Solo interfaces que Claude Code documenta

OpenPeas se conecta a Claude Code solo de las formas que Anthropic documenta. Sigues usando tu propia cuenta y Claude Code sin modificar.

| Qué hace OpenPeas | Qué interfaz documentada usa |
|---|---|
| Ver qué hace cada ventana y pasarle tus respuestas | [Plugins](https://code.claude.com/docs/en/plugins), [Mods](https://code.claude.com/docs/en/plugins/mods/overview) y [hooks](https://code.claude.com/docs/en/hooks) |
| Listar las ventanas en curso | `claude agents --json` ([Agent view](https://code.claude.com/docs/en/agent-view)) |
| Empezar una tarea nueva desde el teléfono | `claude --bg --name` (la primera línea que escribes es el nombre de la sesión, también en la app de escritorio) |
| Mostrar, al abrirla, la conversación de una tarea que empezó antes de instalar OpenPeas, y saber qué modelos, comandos slash integrados y agentes auxiliares puede usar tu Claude Code | El [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) incluido en la app para Mac (Apple silicon): `listSessions`, `getSessionMessages` (se lee solo al abrir una tarea, no se guarda), `supportedModels`, `supportedCommands`, `supportedAgents` |
| Sugerencias diarias | Cuando llevas un rato lejos de la Mac, ejecuta tu propio Claude Code con [`claude -p`](https://code.claude.com/docs/en/headless), con tu propio límite de uso; vienen activadas (puedes desactivarlas). Cada vez le pasa tu trabajo reciente, **Tus hábitos** y lo que hiciste con las sugerencias de los últimos 30 días; todo eso solo se guarda en tu Mac |
| Redactar encargos, revisar entregas y que tu clon prepare respuestas | También `claude -p`, con tu propio límite de uso y todas las herramientas desactivadas: solo ve el texto que se le pasa |

<sub>Enlaces verificados el 10 de noviembre de 2026.</sub>

**OpenPeas nunca:**

- lee, guarda ni reenvía tus datos de inicio de sesión de Claude;
- usa interfaces no documentadas ni lee los archivos internos de Claude Code;
- hace clic por ti en la interfaz de Claude Code;
- llama por su cuenta a ningún modelo de IA (con la única excepción de pasar la voz a texto, explicada arriba);
- crea su propio interruptor para “saltarse todos los permisos” (Bypass permissions es un modo oficial de Claude Code y primero hay que activarlo en Claude).

**Nunca estorba.** Primero se aplican las reglas de permisos que tú mismo configuraste en Claude Code; solo se le pregunta al teléfono lo que ninguna regla decide. Si OpenPeas está cerrado, falla o se queda sin conexión, Claude Code te pregunta en la computadora como siempre. Nada que quede sin respuesta se toma como aprobado.

### Modos de permisos

Los modos de permisos de OpenPeas son los mismos modos oficiales de Claude Code, con los mismos nombres y el mismo significado: **Auto** (Claude Code decide por sí mismo qué deja pasar), **Manual** (te pregunta antes de cambiar cualquier cosa), **Accept edits** (edita archivos sin preguntar, lo demás sí lo pregunta), **Plan** (primero presenta un plan y solo actúa cuando lo apruebas) y **Bypass permissions** (no pregunta nada; primero hay que activarlo en Claude). Las tareas nuevas usan el último modo que elegiste; si nunca elegiste uno, el de la ventana más reciente de esa computadora; y si no hay ninguna, Auto. Después de empezar puedes cambiarlo en cualquier momento desde el teléfono o la Mac, y lo que cambias es el modo de esa misma ventana en la computadora.

OpenPeas no rechaza ningún comando por su cuenta ni agrega límites propios: lo que pasa o no lo deciden Claude Code y tus propias reglas de permisos, y lo que te tiene que preguntar te lo pregunta en el teléfono.

Reportar una vulnerabilidad: [SECURITY.md](SECURITY.md) (en inglés). El modelo de seguridad completo: [docs/security-model.md](docs/security-model.md) (en inglés). La versión para todo público: [Seguridad](https://openpeas.com/es/security) y [Privacidad](https://openpeas.com/es/privacy) en el sitio.

## Comparado con otras opciones

Si quieres manejar desde el teléfono muchas ventanas de Claude Code de tu Mac, y además tener un clon que atienda a quien te busca y intercambiar encargos con tus contactos, elige OpenPeas. Si usas una sola sesión, Remote Control, de Anthropic, es más sencillo. Así se comparan las opciones más comunes.

| | OpenPeas | [Remote Control](https://code.claude.com/docs/en/remote-control) | [Happy](https://github.com/slopus/happy) | SSH + tmux |
|---|---|---|---|---|
| **Quién lo hace** | Producto independiente, de código abierto | Anthropic | Producto independiente, de código abierto (MIT) | Tú mismo lo armas |
| **Qué instalas** | La app del teléfono y la app para Mac | Nada extra: la app de Claude o el navegador | La app del teléfono y la herramienta de línea de comandos `happy` | Una app de SSH en el teléfono, tmux y una forma de llegar a tu computadora (por ejemplo, una VPN) |
| **Qué sesiones maneja** | Todas las ventanas de Claude Code de tu Mac, tanto en la app de escritorio como en la terminal | Las sesiones donde lo activas (`/remote-control`, o en `/config` para todas) | Las sesiones que inicias en la terminal con `happy claude` | Las sesiones que corren dentro de tmux |
| **Muchas ventanas a la vez** | Todas comparten una sola lista **Requiere acción** | En modo servidor, hasta 32 sesiones a la vez; si no, se abren una por una | La documentación no lo dice | Una terminal a la vez |
| **Notificación cuando una ventana te espera** | Sí | Sí | El README no lo dice | No |
| **Sugerencias diarias** | Sí | No | No | No |
| **Clon digital, contactos y encargos** | Sí | No | No | No |
| **Por dónde pasan tus datos** | Cifrados de extremo a extremo, por nuestro intermediario o el tuyo | Por la API de Anthropic, con TLS; mientras estás conectado, la conversación se guarda en los servidores de Anthropic | Cifrados de extremo a extremo, por el intermediario de Happy | Directo a tu computadora por SSH |
| **Servidor propio** | Sí | No | Sí (el intermediario está en el repositorio) | No hace falta |
| **Otras IA de programación** | No, solo Claude Code | No | Sí, incluido Codex | Cualquiera que corra en una terminal |
| **Computadora** | En la primera versión, solo Mac | Donde corra Claude Code | Donde corra `happy` | Cualquier equipo al que puedas entrar por SSH |

**¿Cuál te conviene?**

- **Una sola sesión, y solo para echarle un vistazo de vez en cuando:** usa **Remote Control**. Es oficial de Anthropic, no hay que instalar nada más y quizá ya tienes la app de Claude en el teléfono.
- **Todo en tus manos, sin ningún tercero:** **SSH + tmux** funciona en todas partes, pero tienes que escribir en una terminal en una pantalla pequeña y no hay notificaciones.
- **Usar el Claude Code de tu Mac como tu asistente de IA, que el trabajo avance aunque no estés y, además, tener un clon y contactos:** para eso está **OpenPeas**. Funciona en Mac (la app para Windows ya está en nuestros planes), no funciona en Linux y solo es compatible con Claude Code.

<sub>Los datos de las otras herramientas salen de su propia documentación y de sus README, verificados el 10 de noviembre de 2026. Si algo ya no está al día, [abre un issue](https://github.com/OpenPeas/openpeas/issues). Comparaciones más detalladas (en inglés): [con Remote Control](https://openpeas.com/compare/couchship-vs-claude-code-remote-control), [con Happy](https://openpeas.com/compare/couchship-vs-happy) y [con SSH + tmux](https://openpeas.com/compare/couchship-vs-ssh-tmux).</sub>

## Inicio rápido

Son tres pasos y unos 5 minutos, sin editar archivos de configuración ni instalar herramientas de desarrollo.

1. **Instala la app en tu teléfono e inicia sesión.** Descarga “OpenPeas” desde el [App Store](https://apps.apple.com/app/openpeas/id6842396885). Inicia sesión con Apple, Google o tu correo. Es una cuenta de OpenPeas, no tu cuenta de Claude.
2. **Instala OpenPeas en tu Mac.** [Descárgalo](https://openpeas.com/es/download) y ábrelo. Te muestra qué le va a agregar a Claude Code; haz clic en **Agregar**. En la Mac no hace falta iniciar sesión.
3. **Escanea el código de la Mac.** En la app del teléfono, toca **Escanear** y escanea el código QR que muestra la Mac. Listo.

¿Prefieres instalar la app del teléfono más tarde? Después de hacer clic en **Agregar** en la Mac, elige **Usar primero en esta Mac**: todas tus ventanas y lo que necesita tu decisión aparecen de inmediato en la Mac. Cuando quieras conectar el teléfono, haz clic en **Conectar el teléfono** en la ventana principal, en la miniventana de la barra de menús, en **Configuración** › **Teléfonos y equipos** o en el menú de OpenPeas.

Las ventanas de Claude Code que ya estaban abiertas antes de instalar OpenPeas hay que cerrarlas y volver a abrirlas para tener todas las funciones. OpenPeas te dice cuáles son.

| Necesitas | Versión |
|---|---|
| iPhone y iPad | iOS 15.1 o posterior. La Dynamic Island y la pantalla bloqueada necesitan iOS 17.2 o posterior. En el iPad se usa la misma app, que se adapta a la pantalla. |
| Mac | macOS 14 o posterior, con Apple silicon o Intel |
| Claude Code | 2.1.317 o posterior, en la app de escritorio o en la terminal, con tu propia cuenta |

La app para Mac no está en el Mac App Store, porque las apps de la tienda no pueden iniciar Claude Code. Está firmada y notarizada por Apple, y se actualiza sola.

Guías paso a paso (en inglés): [Instalar en la Mac](https://openpeas.com/guides/install-mac), [Vincular el teléfono](https://openpeas.com/guides/pair-phone) y [Tu primera tarea](https://openpeas.com/guides/first-task).

## Usa tu propio servidor

Sí se puede. Puedes montar tu propio servidor de OpenPeas con el mismo código que usamos nosotros, a partir de un archivo de `docker compose`. Las cuentas y los mensajes se quedan en tu propia máquina, y el teléfono y la Mac se conectan a tu servidor, no al nuestro.

```mermaid
flowchart LR
    subgraph yours["Your server (docker compose)"]
        account["Account service<br/>Node"]
        db[("PostgreSQL")]
        mqtt["Mosquitto<br/>MQTT broker"]
        s3[("Local volume or S3<br/>encrypted file parts")]
        account --- db
        account --- mqtt
        account --- s3
    end
    smtp["Your SMTP server<br/>sign-in emails"]
    push["OpenPeas push relay<br/>push tokens, no messages"]
    apns["Apple push service"]
    phone["Phone app"] <-->|end-to-end encrypted| mqtt
    mac["OpenPeas for Mac"] <-->|end-to-end encrypted| mqtt
    account --> smtp
    account -->|push type only| push --> apns
```

```sh
git clone https://github.com/OpenPeas/openpeas.git && cd openpeas/deploy
cp .env.example .env                    # your domain, an email for the HTTPS certificate, your SMTP server
docker compose up -d                    # HTTPS (Caddy), account service, PostgreSQL, relay, admin console
docker compose exec account couchship-admin create alice   # the first admin for https://your-domain/admin
```

**Conecta tus dispositivos.**

- **Mac:** escribe la dirección de tu servidor en la configuración de OpenPeas. A partir de ahí, el código QR ya la incluye.
- **Teléfono:** en la pantalla de inicio de sesión, toca **Usar mi propio servidor** y escanea el código de la Mac. No tienes que escribir nada.

<p align="center"><img src=".github/assets/use-your-own-server.gif" width="800" alt="En la pantalla de inicio de sesión del teléfono tocas “Usar mi propio servidor”, escaneas el código de la Mac y la dirección de tu servidor se llena sola, sin escribir nada"></p>

**Las notificaciones push siguen pasando por nuestro servidor de notificaciones push.** Apple solo acepta notificaciones firmadas por quien publica la app, así que un servidor propio no puede enviarlas directamente. Ese servidor es gratis, con un máximo de 10,000 notificaciones al día por servidor (si necesitas más, escríbenos). Solo guarda lo necesario para enviarlas (el ID del dispositivo, la plataforma y el token de notificaciones, incluido el de la Dynamic Island, más contadores contra abusos) y nunca guarda mensajes; cuánto tiempo se guarda cada cosa está en la [política de privacidad](https://openpeas.com/es/legal/privacy-policy). Los textos de la pantalla bloqueada que mencionamos arriba también pasan por él; si los desactivas en la configuración de tu servidor, solo se envía cuántas cosas esperan.

**Los contactos no necesitan configuración aparte.** En cuanto tu servidor está en marcha, el chat y los encargos funcionan. Para chatear con un clon en la web, primero hay que darle al servidor tres claves propias; los comandos están en la [sección 3.5 de la guía](docs/self-hosting.md#35-contacts-and-clones) (en inglés).

**Consola de administración.** Tu servidor incluye una consola web: busca, desactiva y elimina cuentas, quita dispositivos, cambia el límite de dispositivos, da de baja las páginas web que creó un clon o la dirección pública de un clon, y ve cuántas personas se registraron y cuántas computadoras están en línea. Los administradores no pueden leer los mensajes ni hacerse pasar por un usuario para aprobar comandos. Cada acción de un administrador queda registrada y no se puede modificar.

<p align="center"><img src=".github/assets/admin-console.png" width="800" alt="La consola de administración de un servidor propio: el detalle de una cuenta y sus dispositivos, sin ningún contenido de mensajes"></p>

El servidor usa la licencia AGPL-3.0. Guía completa, copias de seguridad y actualizaciones: [docs/self-hosting.md](docs/self-hosting.md) (en inglés) y la [guía de servidor propio del sitio](https://openpeas.com/guides/self-host-server) (en inglés).

## Estructura del repositorio y tecnologías

Cada parte de OpenPeas está en este repositorio: la app del teléfono en React Native, la app para Mac en Swift, el núcleo en Rust, el plugin de Claude Code en TypeScript y el servidor en Node.

| Ruta | Qué es | En qué está escrito |
|---|---|---|
| [`apps/mobile`](apps/mobile) | App del teléfono, para iPhone y iPad | TypeScript, React Native; el widget de la Dynamic Island en Swift |
| [`apps/desktop/mac`](apps/desktop/mac) | App para Mac: miniventana de la barra de menús, ventana principal, vinculación y notificaciones. Dibuja lo que dice el núcleo | Swift, SwiftUI, AppKit |
| [`crates/core`](crates/core) | El proceso en segundo plano de la computadora: almacenamiento, conexión al intermediario y al servicio de cuentas, conexión local con el plugin y la interfaz, inicio de Claude Code | Rust |
| [`crates/ledger`](crates/ledger) | El registro y sus reglas: ventanas, tareas, tarjetas y versiones. Sin ninguna E/S | Rust |
| [`crates/crypto`](crates/crypto) | Sobres de cifrado de extremo a extremo, firmas de dispositivo y verificación de vinculación | Rust, RustCrypto |
| [`crates/protocol`](crates/protocol) | Todos los mensajes entre las partes | Rust |
| [`plugin`](plugin) | El plugin de Claude Code, que se carga en cada ventana | TypeScript |
| [`packages/protocol`](packages/protocol) | Tipos de TypeScript compartidos por el plugin y la app del teléfono | TypeScript |
| [`services/account`](services/account) | Cuentas, vinculación, credenciales del intermediario, fragmentos de archivos cifrados, notificaciones push, buzones entre contactos y conversaciones en la web con clones | TypeScript (Node), PostgreSQL, Mosquitto |
| [`services/push-relay`](services/push-relay) | El servidor de notificaciones push, por el que todos los servidores le pasan las notificaciones a Apple; guarda tokens de notificaciones, no mensajes | TypeScript (Node), PostgreSQL |
| [`apps/admin`](apps/admin) | La consola de administración web, que el servicio de cuentas sirve en `/admin` | HTML, JavaScript |
| [`deploy`](deploy) | Docker Compose para tu propio servidor: proxy HTTPS, base de datos con copias de seguridad, intermediario y monitoreo | Docker Compose |
| [`docs`](docs) | Arquitectura, modelo de seguridad, protocolo y servidor propio (en inglés) | Markdown |

```mermaid
flowchart BT
    protocol["crates/protocol"]
    tsproto["packages/protocol<br/>TypeScript types"]
    crypto["crates/crypto"]
    ledger["crates/ledger<br/>pure rules, no I/O"]
    core["crates/core<br/>all I/O on the computer"]
    mac["apps/desktop/mac<br/>draws only"]
    plugin["plugin<br/>no keys"]
    mobile["apps/mobile"]
    ledger --> protocol
    core --> ledger
    core --> crypto
    core --> protocol
    plugin --> tsproto
    mobile --> tsproto
    mac -.->|local socket| core
    plugin -.->|local socket| core
```

Estas reglas las imponen las dependencias, no la buena voluntad:

- `protocol` no depende de ninguna otra parte nuestra; todas las piezas se comunican a través de él.
- `ledger` es puro: entran eventos, sale estado. Cada regla se puede probar por separado, sin Claude Code, sin teléfono y sin intermediario.
- Toda la E/S de la computadora está en `core`, así que sigue corriendo aunque cierres todas las ventanas de la app para Mac.
- La app para Mac no guarda estado ni toma decisiones: dibuja el estado del núcleo y le devuelve los clics.
- `plugin` no tiene claves y nunca responde por su cuenta; si el núcleo no contesta, Claude Code te pregunta como siempre.
- Para lo que se envía entre apps, el servidor no tiene código capaz de descifrarlo: no puede por diseño, no solo porque una regla se lo prohíba. Las conversaciones en la web con clones son aparte: están en `services/account/src/web` y usan claves propias del servidor.

## Compilar desde el código fuente

Todas las partes de OpenPeas se compilan en una Mac, y la app para iOS y la app para Mac necesitan macOS sí o sí.

| Herramienta | Versión |
|---|---|
| Node | 26 (ver `.node-version`) |
| pnpm | 12 (`npm install -g pnpm@12`) |
| Rust | La versión está en `rust-toolchain.toml` (instala primero [rustup](https://rustup.rs)) |
| Xcode | 27, con el simulador de iOS |
| XcodeGen | La más reciente (`brew install xcodegen`); genera el proyecto de Xcode de la app para Mac |
| CocoaPods | 1.17, instalado con Bundler |
| PostgreSQL y Mosquitto | 16 y la versión actual, para las pruebas del servidor |
| Claude Code | La versión actual |

```sh
npm install -g pnpm@12 && pnpm install   # phone app, plugin, shared packages
pnpm check                          # format, lint, type check
cargo test                          # Rust crates
```

- **App del teléfono:** `cd apps/mobile && bundle install && cd ios && bundle exec pod install`, y luego ejecútala desde Xcode.
- **App para Mac:** ejecuta `xcodegen` en `apps/desktop/mac` y abre `CouchShip.xcodeproj`; `sh apps/desktop/mac/scripts/test-all.sh` corre todas las pruebas del lado de la Mac. El núcleo y el plugin se compilan y se prueban solo con `cargo` y `node`; únicamente la app para Mac necesita Xcode.
- **Servidor:** `cd services/account && npm ci && sh scripts/selfcheck.sh` corre todas las pruebas del servidor.

La compilación nativa consume muchos recursos; con 16 GB de memoria o más, todo va mucho mejor. Para dispositivos físicos, notificaciones push e inicio de sesión con Apple necesitas tu propia cuenta de Apple Developer; todo lo demás funciona en el simulador.


## Hoja de ruta

La primera versión es para iPhone y Mac; lo siguiente que tenemos planeado es la app para Windows.

**La primera versión incluye:** la app para iPhone (que también funciona en iPad), la app para Mac, el plugin de Claude Code, el intermediario y el servicio de cuentas, contactos y encargos, el clon y el chat en la web, servidor propio con consola de administración, y seis idiomas (inglés, chino simplificado, japonés, coreano, francés y español).

| Estado | Qué |
|---|---|
| Planeado | App para Windows. El núcleo en Rust se escribió desde el principio para poder compilarse en Windows; la app para Windows viene después de la de Mac. |
| Planeado | Seguimiento posterior, como “recuérdamelo más tarde”, revisiones de entregas y un resumen al final del día |
| Sin decidir | App para Linux, HarmonyOS, Apple Watch |
| No está en nuestros planes | IA de programación distintas de Claude Code |

Si tienes ideas, cuéntanoslas en las [Discussions](https://github.com/OpenPeas/openpeas/discussions/categories/ideas).

## Preguntas frecuentes

<details>
<summary><strong>¿OpenPeas necesita mis datos de inicio de sesión de Claude o una API key?</strong></summary>

No. OpenPeas nunca lee, guarda ni reenvía tus datos de inicio de sesión de Claude ni tu API key. Claude Code sigue ejecutándose en tu computadora con tu propia cuenta, y OpenPeas solo se conecta a él mediante interfaces que Anthropic documenta (como plugins y hooks). Tu cuenta de OpenPeas y tu cuenta de Claude son independientes. [Más detalles en la página de seguridad](https://openpeas.com/es/security).
</details>

<details>
<summary><strong>¿OpenPeas hace más lenta mi Mac?</strong></summary>

No. Con 23 ventanas de Claude Code abiertas y OpenPeas solo en la barra de menús, la interfaz de OpenPeas casi no usa procesador (cerca de 0 %) y ocupa 22 MB de memoria, y el proceso en segundo plano usa alrededor de 2.6 % del procesador y 46 MB; con la ventana principal abierta, la interfaz ocupa unos 78 MB. En cada ventana de Claude Code, el plugin agrega entre 0.05 % y 0.1 % de uso del procesador. Puedes comprobarlo tú mismo buscando `couchship` en el Monitor de Actividad.
</details>

<details>
<summary><strong>¿Las sugerencias diarias de OpenPeas mejoran con el uso?</strong></summary>

Sí. Las sugerencias diarias de OpenPeas aprenden de lo que haces con ellas. Tu Mac anota lo que tocaste en los últimos 30 días (**Empezar**, **Hecho**, **Más tarde**, **Ignorar**, **No recordar más**), el motivo que elegiste y lo que escribiste en **Decirle a Claude**, y la próxima vez se lo pasa a Claude junto con las reglas de cómo usar cada cosa: lo que marcaste como hecho o guardaste para más tarde ya no vuelve como sugerencia nueva, lo que ignoraste 3 días seguidos baja en la lista, y si marcas **No es correcto**, Claude revisa en qué se equivocó. Claude también escribe hasta 10 de **Tus hábitos**, que puedes borrar en la configuración. En **De dónde salen las sugerencias** ves cuántas de tus respuestas se tomaron en cuenta esta vez. [Cómo aprende de lo que le dices](https://openpeas.com/learn/make-claude-code-learn-from-feedback) (en inglés).
</details>

<details>
<summary><strong>¿OpenPeas puede ver mi código?</strong></summary>

No. OpenPeas cifra el código, los comandos y las conversaciones en tus propios dispositivos; el servidor de OpenPeas no tiene las claves y no puede abrirlos. Hay dos excepciones: las pocas líneas cortas de la Dynamic Island y la pantalla bloqueada del iPhone (el nombre de la tarea, lo que tienes que decidir y el inicio del comando), que puedes desactivar en la app; y el dictado por voz, cuya grabación pasa por nuestro servidor hasta Soniox, un servicio de reconocimiento de voz, para convertirla en texto. Las conversaciones en la web con un clon son otro caso: nuestro servidor sí puede leerlas. [Qué guarda el servidor](#qué-ve-el-servidor-y-qué-no).
</details>

<details>
<summary><strong>¿En qué se diferencia OpenPeas de Remote Control, la función oficial?</strong></summary>

Remote Control de Claude Code te deja seguir una sesión de Claude Code desde el teléfono o el navegador. OpenPeas maneja muchas ventanas a la vez: todo lo que necesita tu decisión está en una sola lista, ves en qué va cada tarea y cada día te sugiere qué hacer después; además, tienes un clon que atiende a quien te busca y puedes intercambiar encargos con tus contactos. Remote Control es oficial de Anthropic y no hay que instalar otra app. [Comparación completa](#comparado-con-otras-opciones).
</details>

<details>
<summary><strong>¿Usar Claude Code desde el teléfono gasta más de mi límite de uso?</strong></summary>

No. Ver el avance y tocar botones en OpenPeas no gasta nada de tu límite. Lo que le escribes a una ventana desde el teléfono cuenta igual que si lo escribieras en la computadora. Algunas funciones usan un poco de tu propio límite: las sugerencias diarias (vienen activadas y puedes desactivarlas), convertir en tarjetas con opciones las preguntas que una ventana te hace solo con texto, y, cuando los usas, los encargos y las respuestas que prepara tu clon. OpenPeas nunca llama por su cuenta a un modelo de IA, salvo para pasar a texto lo que dictas.
</details>

<details>
<summary><strong>Para usar Claude Code desde el teléfono, ¿la computadora tiene que estar siempre encendida?</strong></summary>

Sí. Claude Code se ejecuta en tu computadora: si entra en reposo, cierras la tapa o la apagas, se detiene. Cuando la computadora está desconectada, OpenPeas te lo muestra en el teléfono. Las respuestas que envíes mientras tanto se entregan cuando vuelva, y las que hayan vencido nunca se ejecutan. Mientras hay una tarea en curso, OpenPeas evita que la Mac entre en reposo, siempre que no cierres la tapa. Para chatear con tus contactos no hace falta que la computadora esté encendida.
</details>

<details>
<summary><strong>¿OpenPeas funciona con la app de escritorio de Claude Code o solo con la línea de comandos?</strong></summary>

Con las dos. El plugin de OpenPeas se carga en cada ventana de Claude Code de tu Mac, ya sea en la app de escritorio de Claude o en la terminal. Necesitas Claude Code 2.1.317 o posterior. Las ventanas que ya estaban abiertas antes de instalar OpenPeas hay que volver a abrirlas.
</details>

<details>
<summary><strong>Si pierdo el teléfono, ¿alguien puede controlar mi computadora?</strong></summary>

Desde otro teléfono o desde la Mac, quita el teléfono perdido de tu cuenta de OpenPeas y ya no podrá conectarse a tu computadora. Su clave está guardada en el almacenamiento seguro del teléfono, y un dispositivo que quitas se desconecta al instante.
</details>

<details>
<summary><strong>¿Cómo se manejan los permisos de las tareas que asigno desde el teléfono?</strong></summary>

Igual que en Claude Code. Los modos de OpenPeas son los oficiales: Auto, Manual, Accept edits, Plan y Bypass permissions. De forma predeterminada se usa el último que elegiste, y puedes cambiarlo en cualquier momento después de empezar. OpenPeas no rechaza ningún comando por su cuenta ni agrega límites propios; lo que te tiene que preguntar te lo pregunta en el teléfono. [Modos de permisos](#modos-de-permisos).
</details>

<details>
<summary><strong>¿OpenPeas es de código abierto? ¿Con qué licencia?</strong></summary>

Sí, OpenPeas es completamente de código abierto. La app del teléfono, la app para Mac, el plugin y el servidor están todos en este repositorio. El servidor (incluido el servidor de notificaciones push) usa AGPL-3.0, y las apps y el plugin usan Apache-2.0.
</details>

<details>
<summary><strong>¿OpenPeas cuesta algo?</strong></summary>

Es gratis y de código abierto.
</details>

Más preguntas: [las preguntas frecuentes del sitio](https://openpeas.com/es/faq).

## Contribuir

Los reportes de bugs y las ideas son bienvenidos. No aceptamos pull requests de código; en [CONTRIBUTING.md](CONTRIBUTING.md) (en inglés) explicamos por qué y en qué sí puedes ayudar. Si tienes preguntas, escríbelas en las [Discussions](https://github.com/OpenPeas/openpeas/discussions). Por favor, respeta nuestro [código de conducta](CODE_OF_CONDUCT.md) (en inglés).

## Licencia, agradecimientos y aviso

**Licencia.** El servidor, incluido el de notificaciones push: [AGPL-3.0](services/LICENSE). La app del teléfono, la app para Mac y el plugin: [Apache-2.0](LICENSE).

**Agradecimientos.** OpenPeas se basa en proyectos de código abierto, entre ellos React Native, Tokio, Serde, los crates de RustCrypto, rusqlite y SQLite, rumqttc, rustls, Fastify, PostgreSQL, Eclipse Mosquitto, noble-curves y Sparkle. La lista completa y sus licencias están en [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

**Aviso.** OpenPeas es un producto independiente. Anthropic no lo creó, no lo respalda ni lo patrocina. Claude y Claude Code son marcas comerciales de Anthropic. Apple y el logotipo de Apple son marcas comerciales de Apple Inc., registradas en EE. UU. y otros países. App Store es una marca de servicio de Apple Inc.

<sub>Última actualización de este README: 17 de diciembre de 2026.</sub>
