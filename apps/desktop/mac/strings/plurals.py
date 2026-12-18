# Singular and plural forms for strings with a count (no "1 tasks").
# build.py turns each {one|other} into a plural variable in <lang>.lproj/Localizable.stringsdict;
# the plain row in the other tables stays as the fallback. A count inside {…} that is not the only
# count in the string needs its position (%2$lld). Chinese, Japanese and Korean have no plural forms.
# Keys here must exist in another table; ROWS is empty so build.py's table loader skips this file.
ROWS = []

PLURALS = {
    # the task window shown to the other person (ask_window.py)
    'askwin.count %lld': {'en': '{%lld line|%lld lines}', 'fr': '{%lld ligne|%lld lignes}', 'es': '{%lld línea|%lld líneas}'},
    'askwin.maskedMine %lld %@': {'en': '{%1$lld line looked|%1$lld lines looked} like passwords and weren’t shown to %2$@', 'fr': '{%1$lld ligne ressemblait|%1$lld lignes ressemblaient} à des mots de passe et n’ont pas été montrées à %2$@', 'es': '{%1$lld línea parecía|%1$lld líneas parecían} contraseñas y no se mostraron a %2$@'},
    'askwin.maskedTheirs %lld': {'en': '{%lld line looked|%lld lines looked} like passwords and weren’t sent', 'fr': '{%lld ligne ressemblait|%lld lignes ressemblaient} à des mots de passe et n’ont pas été envoyées', 'es': '{%lld línea parecía|%lld líneas parecían} contraseñas y no se enviaron'},
    # how much was done in a background task’s details
    'bg.nRun %lld': {'en': 'Ran {%lld command|%lld commands}', 'fr': '{%lld commande lancée|%lld commandes lancées}', 'es': '{%lld comando ejecutado|%lld comandos ejecutados}'},
    'bg.nEdit %lld': {'en': 'Edited {%lld file|%lld files}', 'fr': '{%lld fichier modifié|%lld fichiers modifiés}', 'es': '{%lld archivo editado|%lld archivos editados}'},
    'bg.nRead %lld': {'en': 'Read {%lld file|%lld files}', 'fr': '{%lld fichier lu|%lld fichiers lus}', 'es': '{%lld archivo leído|%lld archivos leídos}'},
    'bg.nSearch %lld': {'en': 'Searched {%lld time|%lld times}', 'fr': '{%lld recherche|%lld recherches}', 'es': '{%lld búsqueda|%lld búsquedas}'},
    'bg.nAgent %lld': {'en': 'Sent {%lld helper|%lld helpers}', 'fr': '{%lld assistant envoyé|%lld assistants envoyés}', 'es': '{%lld ayudante enviado|%lld ayudantes enviados}'},
    'bg.nWeb %lld': {'en': 'Looked online {%lld time|%lld times}', 'fr': '{%lld recherche web|%lld recherches web}', 'es': '{%lld búsqueda web|%lld búsquedas web}'},
    'bg.listTitle %lld': {'en': '{%lld still running|%lld still running}', 'fr': '{%lld encore en cours|%lld encore en cours}', 'es': '{%lld sigue en marcha|%lld siguen en marcha}'},

    'bg.many %lld %@': {
        'en': '{%lld thing|%lld things} in the background · %@',
        'fr': '{%lld tâche|%lld tâches} en arrière-plan · %@',
        'es': '{%lld tarea|%lld tareas} en segundo plano · %@',
    },

    'steps.doneLine %lld': {
        'en': 'Checklist · {%lld step done|all %lld steps done}',
        'fr': 'Liste · {%lld étape faite|les %lld étapes sont faites}',
        'es': 'Lista · {%lld paso hecho|los %lld pasos hechos}',
    },

    'task.splitOff %lld': {
        'en': '{%lld task split off from here|%lld tasks split off from here}',
        'fr': '{%lld tâche issue d’ici|%lld tâches issues d’ici}',
        'es': '{%lld tarea surgida de aquí|%lld tareas surgidas de aquí}',
    },
    'explain.more %lld': {
        'en': '{%lld more step|%lld more steps}; see the command',
        'fr': '{%lld étape de plus|%lld étapes de plus} ; voir la commande',
        'es': '{%lld paso más|%lld pasos más}; mira el comando',
    },
    'explain.joinMore %lld': {
        'en': '; {%lld more step|%lld more steps}',
        'fr': ' ; {%lld étape de plus|%lld étapes de plus}',
        'es': '; {%lld paso más|%lld pasos más}',
    },

    'fold.run %lld': {
        'en': 'ran {%lld command|%lld commands}',
        'fr': '{%lld commande lancée|%lld commandes lancées}',
        'es': '{%lld comando ejecutado|%lld comandos ejecutados}',
    },
    'fold.edit %lld': {
        'en': 'changed {%lld file|%lld files}',
        'fr': '{%lld fichier modifié|%lld fichiers modifiés}',
        'es': '{%lld archivo cambiado|%lld archivos cambiados}',
    },
    'fold.read %lld': {
        'en': 'read {%lld file|%lld files}',
        'fr': '{%lld fichier lu|%lld fichiers lus}',
        'es': '{%lld archivo leído|%lld archivos leídos}',
    },
    'fold.search %lld': {
        'en': 'searched {%lld time|%lld times}',
        'fr': '{%lld recherche|%lld recherches}',
        'es': '{%lld búsqueda|%lld búsquedas}',
    },
    'fold.agent %lld': {
        'en': 'sent {%lld helper|%lld helpers}',
        'fr': '{%lld assistant envoyé|%lld assistants envoyés}',
        'es': '{%lld ayudante enviado|%lld ayudantes enviados}',
    },
    'fold.web %lld': {
        'en': 'looked up the web {%lld time|%lld times}',
        'fr': '{%lld recherche sur le web|%lld recherches sur le web}',
        'es': '{%lld consulta en la web|%lld consultas en la web}',
    },
    'fold.failed %lld': {
        'en': '{%lld step failed|%lld steps failed}',
        'fr': '{%lld étape en échec|%lld étapes en échec}',
        'es': '{%lld paso falló|%lld pasos fallaron}',
    },
    # follows the official wording, starting with “Working”
    'beat.runN %lld %@': {
        'en': 'Working · {%1$lld command|%1$lld commands} · %2$@',
        'fr': 'En cours · {%1$lld commande|%1$lld commandes} · %2$@',
        'es': 'En curso · {%1$lld comando|%1$lld comandos} · %2$@',
    },
    # several questions asked together
    'tasks.stAnswerN %lld': {
        'en': 'Needs input · {%lld question|%lld questions}',
        'fr': 'Action requise · {%lld question|%lld questions}',
        'es': 'Requiere acción · {%lld pregunta|%lld preguntas}',
    },
    'beat.helpers %lld %@': {
        'en': '{%1$lld helper|%1$lld helpers} working · %2$@',
        'fr': '{%1$lld assistant au travail|%1$lld assistants au travail} · %2$@',
        'es': '{%1$lld ayudante trabajando|%1$lld ayudantes trabajando} · %2$@',
    },
    'type.questionParts %lld': {
        'en': 'Question · {%lld question|%lld questions}',
        'fr': 'Question · {%lld question|%lld questions}',
        'es': 'Pregunta · {%lld pregunta|%lld preguntas}',
    },
    'bar.answersN %lld': {
        'en': '{%lld answer|%lld answers}',
        'fr': '{%lld réponse|%lld réponses}',
        'es': '{%lld respuesta|%lld respuestas}',
    },
    'card.answerParts %lld %@': {
        'en': 'Answer {%1$lld question|%1$lld questions}: %2$@',
        'fr': 'Répondre à {%1$lld question|%1$lld questions} : %2$@',
        'es': 'Responder {%1$lld pregunta|%1$lld preguntas}: %2$@',
    },
    'where.busy %lld': {
        'en': '{Changed %lld file, still working|Changed %lld files, still working}',
        'fr': '{%lld fichier modifié, travail en cours|%lld fichiers modifiés, travail en cours}',
        'es': '{%lld archivo cambiado, sigue trabajando|%lld archivos cambiados, sigue trabajando}',
    },
    'where.unfinished %lld': {
        'en': 'Changed {%lld file|%lld files}, not done yet',
        'fr': '{%lld fichier modifié, pas encore prêt à fusionner|%lld fichiers modifiés, pas encore prêts à fusionner}',
        'es': '{%lld archivo cambiado, aún no listo para fusionar|%lld archivos cambiados, aún no listos para fusionar}',
    },
    'where.direct %lld': {
        'en': '{Changed %lld file, right in the project|Changed %lld files, right in the project}',
        'fr': '{%lld fichier modifié directement dans le projet|%lld fichiers modifiés directement dans le projet}',
        'es': '{%lld archivo cambiado directamente en el proyecto|%lld archivos cambiados directamente en el proyecto}',
    },
    "today.written %@ %@ %lld %lld": {
        "en": "Written %1$@ · Read %2$@: {%3$lld window|%3$lld windows} (%4$lld left no record)",
        "fr": "Rédigé à %1$@ · Lu : %2$@, {%3$lld fenêtre|%3$lld fenêtres} (%4$lld sans historique)",
        "es": "Escrito a las %1$@ · Leído: %2$@, {%3$lld ventana|%3$lld ventanas} (%4$lld sin registros)",
    },
    "today.written %@ %@ %lld": {
        "en": "Written %1$@ · Read %2$@: {%3$lld window|%3$lld windows}",
        "fr": "Rédigé à %1$@ · Lu : %2$@, {%3$lld fenêtre|%3$lld fenêtres}",
        "es": "Escrito a las %1$@ · Leído: %2$@, {%3$lld ventana|%3$lld ventanas}",
    },
    "today.sourceBody %lld %lld": {
        "en": "The daily job runs on your computer: it read {%1$lld window’s|%1$lld windows’} records and your feedback; {%2$lld window|%2$lld windows} had none. It only reads records and never changes your files.",
        "fr": "La tâche quotidienne tourne sur votre ordinateur : elle a lu l’historique de {%1$lld fenêtre|%1$lld fenêtres} et vos retours ; {%2$lld fenêtre n’en avait pas|%2$lld fenêtres n’en avaient pas}. Elle ne fait que lire et ne modifie jamais vos fichiers.",
        "es": 'La tarea diaria se ejecuta en tu computadora: leyó los registros de {%1$lld ventana|%1$lld ventanas} y tus comentarios; {%2$lld ventana no tenía|%2$lld ventanas no tenían}. Solo lee registros y nunca cambia tus archivos.',
    },
    "auto.today %lld %lld": {
        "fr": "Aujourd’hui {%1$lld autorisée|%1$lld autorisées}, {%2$lld refusée|%2$lld refusées}",
        "es": "Hoy {%1$lld permitida|%1$lld permitidas}, {%2$lld rechazada|%2$lld rechazadas}",
    },
    "auto.yourN %lld": {
        "fr": "{%lld règle à vous|%lld règles à vous}",
        "es": "{%lld regla tuya|%lld reglas tuyas}",
    },
    "search.found %lld": {
        "fr": "{%lld résultat|%lld résultats}",
        "es": "{%lld resultado|%lld resultados}",
    },
    'diff.moreFiles %lld': {
        'en': '{%lld more file not listed (too many; only the first 200 are)|%lld more files not listed (too many; only the first 200 are)}',
        'fr': '{%lld autre fichier non listé (trop nombreux ; seuls les 200 premiers le sont)|%lld autres fichiers non listés (trop nombreux ; seuls les 200 premiers le sont)}',
        'es': '{%lld archivo más sin listar (demasiados; solo se listan los 200 primeros)|%lld archivos más sin listar (demasiados; solo se listan los 200 primeros)}',
    },
    'diff.small %lld': {
        'en': '{%lld file · still working|%lld files · still working}',
        'fr': '{%lld fichier · travail en cours|%lld fichiers · travail en cours}',
        'es': '{%lld archivo · sigue trabajando|%lld archivos · sigue trabajando}',
    },
    'tasks.uncommitted %lld': {
        'en': '{%lld file changed|%lld files changed}',
        'fr': '{%lld fichier modifié|%lld fichiers modifiés}',
        'es': '{%lld archivo cambiado|%lld archivos cambiados}',
    },
    "release.takesN %lld": {
        "fr": "{%lld fusionnée|%lld fusionnées} depuis la dernière version",
        "es": "{%lld fusionada|%lld fusionadas} desde la última versión",
    },
    "card.longCommand %lld": {
        "en": "Wants to run a long command ({%lld line|%lld lines})",
        "fr": "Veut exécuter une longue commande ({%lld ligne|%lld lignes})",
        "es": "Quiere ejecutar un comando largo ({%lld línea|%lld líneas})",
    },
    "banner.reopen %lld": {
        "en": "{%lld window needs reopening once to take messages from your phone|%lld windows need reopening once to take messages from your phone}",
        "fr": "{%lld fenêtre doit être rouverte une fois pour recevoir vos messages du téléphone|%lld fenêtres doivent être rouvertes une fois pour recevoir vos messages du téléphone}",
        "es": "{%lld ventana debe reabrirse una vez para recibir mensajes desde el teléfono|%lld ventanas deben reabrirse una vez para recibir mensajes desde el teléfono}",
    },
    "explain.reopenTitle %lld": {
        "en": "{%lld window needs reopening once to take messages from your phone|%lld windows need reopening once to take messages from your phone}",
        "fr": "{%lld fenêtre doit être rouverte une fois pour recevoir vos messages du téléphone|%lld fenêtres doivent être rouvertes une fois pour recevoir vos messages du téléphone}",
        "es": "{%lld ventana debe reabrirse una vez para recibir mensajes desde el teléfono|%lld ventanas deben reabrirse una vez para recibir mensajes desde el teléfono}",
    },
    "set.devicesSummary %lld %lld": {
        "en": "{%1$lld computer|%1$lld computers}  {%2$lld phone|%2$lld phones}",
        "fr": "{%1$lld ordinateur|%1$lld ordinateurs}  {%2$lld téléphone|%2$lld téléphones}",
        "es": '{%1$lld computadora|%1$lld computadoras}  {%2$lld teléfono|%2$lld teléfonos}',
    },
    "set.keepDays %lld": {
        "en": "Kept {%lld day|%lld days}",
        "fr": "Conservé {%lld jour|%lld jours}",
        "es": "Se guarda {%lld día|%lld días}",
    },
    "set.days %lld": {
        "en": "{%lld day|%lld days}",
        "fr": "{%lld jour|%lld jours}",
        "es": "{%lld día|%lld días}",
    },
    "usage.helpers %lld": {
        "en": "{%lld helper|%lld helpers}",
        "fr": "{%lld assistant|%lld assistants}",
        "es": "{%lld ayudante|%lld ayudantes}",
    },
    "usage.subagents %lld": {
        "en": "{%lld helper it started|%lld helpers it started}",
        "fr": "{%lld assistant lancé|%lld assistants lancés}",
        "es": "{%lld ayudante que lanzó|%lld ayudantes que lanzó}",
    },
    "usage.restN %lld": {
        "en": "{%lld more task|%lld more tasks}",
        "fr": "{%lld autre tâche|%lld autres tâches}",
        "es": "{%lld tarea más|%lld tareas más}",
    },
    # Only ever shown with 2 days or more; the singular is here for the check.
    'usage.lastN %lld': {
        'en': '{%lld day|%lld days}',
        'fr': '{%lld dernier jour|%lld derniers jours}',
        'es': '{Último %lld día|Últimos %lld días}',
    },
    'usage.tasksN %lld': {
        'en': 'Tasks, last {%lld day|%lld days}',
        'fr': 'Tâches · {%lld dernier jour|%lld derniers jours}',
        'es': 'Tareas · {último %lld día|últimos %lld días}',
    },
    # Line counts (shared_wording.py).
    'lines.add %lld': {
        'en': '{%lld line added|%lld lines added}',
        'fr': '{%lld ligne ajoutée|%lld lignes ajoutées}',
        'es': '{%lld línea agregada|%lld líneas agregadas}',
    },
    'lines.del %lld': {
        'en': '{%lld line removed|%lld lines removed}',
        'fr': '{%lld ligne supprimée|%lld lignes supprimées}',
        'es': '{%lld línea quitada|%lld líneas quitadas}',
    },
    # A number's list (usage_and_suggestions.py).
    'recap.nFiles %lld': {
        'en': '{%lld file|%lld files}',
        'fr': '{%lld fichier|%lld fichiers}',
        'es': '{%lld archivo|%lld archivos}',
    },
    'recap.nCommands %lld': {
        'en': '{%lld command|%lld commands}',
        'fr': '{%lld commande|%lld commandes}',
        'es': '{%lld comando|%lld comandos}',
    },
    # 2026-12-04, the phone's words.
    'tasks.hiddenRow %lld': {
        'fr': '{%lld ignorée|%lld ignorées}',
        'es': '{%lld ignorada|%lld ignoradas}',
    },
    'tasks.projectHalfway %lld': {
        'es': '{%lld te espera|%lld te esperan}',
    },
}
