// Rewriting the text when a contact's message arrives by push on Android.
// The push carries data only (no notification) and only pp.kind, pp.seq, pp.ask, not who sent it:
// read the small catalog the main app handed over (the same JSON as src/people/notify.ts; here it is encrypted with a Keystore key and stored in the app's private directory)
// -> fetch that one item with a dedicated token that can fetch only one -> decrypt it with the precomputed session key -> the title is who, the body is the message / [image] / [file] name.
// Only that contact's device and this phone can compute the session key, so a successful decrypt shows it came from them (Ed25519 signature verification needs API 33 and the minimum is 24, so it is skipped here; the main app still verifies when storing).
// Request traffic (people_decide, people_event) and cards sent by my own computer: what to write and whether to make a sound follow the rules in src/people/askNotice.ts (AskNotice.kt).
// If it cannot be fetched or decrypted: return null and PushService uses the default text. [Not compiled, not tested on a device]
package com.contrarian.couchship.people

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class PeoplePreview(val title: String, val body: String, val peer: String, val quiet: Boolean, val askId: String? = null)

object PeopleNotify {
  private const val ALIAS = "pp.people.notify"
  private const val DIR = "people-notify"
  private const val FILE = "catalog.bin"

  private fun file(ctx: Context) = File(File(ctx.filesDir, DIR), FILE)

  private fun key(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    gen.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build())
    return gen.generateKey()
  }

  /** Each time contacts, keys, or reminder settings change, the main app hands over a copy (plain JSON); it is stored here encrypted */
  fun save(ctx: Context, json: String) {
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, key())
    val ct = c.doFinal(json.toByteArray(Charsets.UTF_8))
    val f = file(ctx)
    f.parentFile?.mkdirs()
    val tmp = File(f.parentFile, "$FILE.tmp")
    tmp.writeBytes(c.iv + ct)
    tmp.renameTo(f)
  }

  fun clear(ctx: Context) {
    File(ctx.filesDir, DIR).deleteRecursively()
    try {
      KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS)
    } catch (_: Exception) {
    }
  }

  fun load(ctx: Context): JSONObject? = try {
    val raw = file(ctx).readBytes()
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, 12))
    JSONObject(String(c.doFinal(raw, 12, raw.size - 12), Charsets.UTF_8)).takeIf { it.optInt("v") == 1 }
  } catch (_: Exception) {
    null
  }

  private fun b64(s: String): ByteArray = Base64.decode(s, Base64.DEFAULT)

  /** A push arrived: fetch that item, decrypt it, and return what to show on the lock screen; must finish within 10 seconds (a Firebase rule) */
  fun fetchPreview(ctx: Context, seq: String): PeoplePreview? {
    val cat = load(ctx) ?: return null
    val token = cat.optString("token", "").takeIf { it.isNotEmpty() } ?: return null
    if (cat.optLong("token_exp") < System.currentTimeMillis()) return null
    return try {
      val conn = URL(cat.optString("api") + "/v1/people/inbox/item?seq=" + URLEncoder.encode(seq, "UTF-8")).openConnection() as HttpURLConnection
      conn.connectTimeout = 4000
      conn.readTimeout = 5000
      conn.setRequestProperty("Authorization", "Bearer $token")
      if (conn.responseCode != 200) return null
      val top = JSONObject(conn.inputStream.bufferedReader().readText())
      val item = top.optJSONObject("item") ?: top
      val env = item.optJSONObject("envelope") ?: item.optString("envelope", "").takeIf { it.isNotEmpty() }?.let { JSONObject(String(b64(it), Charsets.UTF_8)) } ?: return null
      preview(cat, env)
    } catch (_: Exception) {
      null
    }
  }

  /** Same as preview() in src/people/notify.ts (Android does not verify signatures, see the file header) */
  fun preview(cat: JSONObject, e: JSONObject): PeoplePreview? {
    val kind = e.optString("kind")
    // The version 2 envelope carries the device's own id dk_... and also which server each side is on
    val v2 = e.optInt("v", 1) == 2
    if (e.optString("to_device") != cat.optString(if (v2) "device_key" else "device") || kind !in setOf("chat", "ask", "self")) return null
    val from = e.optString("from_account")
    val k = cat.optJSONObject("keys")?.optJSONObject(e.optString("from_device")) ?: return null
    if (k.optString("account") != from) return null
    val mine = from == cat.optString("account")
    // Copies sent from my own other devices do not make a sound
    if (kind == "chat" && mine) return null
    val name = cat.optJSONObject("names")?.optString(from, "") ?: ""
    val quiet = (cat.optJSONObject("notify")?.optString(from, "all") ?: "all") != "all"
    val strings = cat.optJSONObject("strings") ?: JSONObject()
    val fields = if (v2) listOf("v", "msg_id", "kind", "from_account", "from_device", "from_server", "to_account", "to_device", "to_server", "sent_at", "dev_seq", "key_id")
    else listOf("v", "msg_id", "kind", "from_account", "from_device", "to_account", "to_device", "sent_at", "dev_seq", "key_id")
    val aad = fields.joinToString("|") { e.opt(it)?.toString() ?: "" }
    val plain = try {
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.DECRYPT_MODE, SecretKeySpec(b64(k.optString("k")), "AES"), GCMParameterSpec(128, b64(e.optString("nonce"))))
      c.updateAAD(aad.toByteArray(Charsets.UTF_8))
      JSONObject(String(c.doFinal(b64(e.optString("body"))), Charsets.UTF_8))
    } catch (_: Exception) {
      // Cannot decrypt: the session key does not match, so the sender named above cannot be trusted
      return null
    }
    if (kind != "chat") return previewAsk(cat, from, mine, kind, plain)
    val title = name.ifEmpty { "CouchShip" }
    val fallback = strings.optString("msgFrom").replace("{name}", name)
    if (plain.optString("type") != "chat.say") return PeoplePreview(title, fallback, from, quiet)
    val text = plain.optString("text", "").trim().replace(Regex("\\s+"), " ")
    // Matches the profanity list: do not reveal the original text on the lock screen, fall back to "{name} sent a message"
    if (text.isNotEmpty() && maskHit(cat.optJSONObject("words"), text)) return PeoplePreview(title, fallback, from, quiet)
    var body = text.take(200)
    if (body.isEmpty()) {
      val f = plain.optJSONArray("files")?.optJSONObject(0)
      if (f != null) body = if (f.optString("mime").startsWith("image/")) strings.optString("image") else strings.optString("file").replace("{name}", f.optString("name"))
    }
    return PeoplePreview(title, body.ifEmpty { fallback }, from, quiet)
  }

  /** Same as previewAsk() in src/people/notify.ts: return null for unknown kinds (use the default text) */
  private fun previewAsk(cat: JSONObject, from: String, mine: Boolean, kind: String, p: JSONObject): PeoplePreview? {
    val ask = cat.optJSONObject("ask") ?: return null
    if (mine != (kind == "self") || mine != (p.optString("type") == "self.notice")) return null
    val peer = if (!mine) from else p.optString("peer", "").ifEmpty { p.optString("web_thread_id", "").let { if (it.isEmpty()) "" else "web:$it" } }
    val id = p.optString("ask_id", "").takeIf { it.isNotEmpty() }
    val name = cat.optJSONObject("names")?.optString(peer, "") ?: ""
    val strings = ask.optJSONObject("strings") ?: JSONObject()
    val n = AskNotice.of(p, cat.optString("account"), name, ask.optJSONObject("tiers")?.optString(peer, "me") ?: "me", id?.let { ask.optJSONObject("asks")?.optJSONObject(it) }, strings) ?: return null
    // What the other side wrote matches the profanity list: do not reveal it on the lock screen, only say something happened
    if (!mine && maskHit(cat.optJSONObject("words"), "${n.title} ${n.body}")) return PeoplePreview(name.ifEmpty { "CouchShip" }, strings.optString("otherBody"), peer, n.quiet, id)
    return PeoplePreview(n.title, n.body, peer, n.quiet, id)
  }

  private val LETTER_OR_NUMBER = setOf(
    Character.UPPERCASE_LETTER, Character.LOWERCASE_LETTER, Character.TITLECASE_LETTER, Character.MODIFIER_LETTER, Character.OTHER_LETTER,
    Character.DECIMAL_DIGIT_NUMBER, Character.LETTER_NUMBER, Character.OTHER_NUMBER,
  ).map { it.toInt() }.toSet()
  private val PUNCT_OR_SYMBOL = setOf(
    Character.CONNECTOR_PUNCTUATION, Character.DASH_PUNCTUATION, Character.START_PUNCTUATION, Character.END_PUNCTUATION,
    Character.INITIAL_QUOTE_PUNCTUATION, Character.FINAL_QUOTE_PUNCTUATION, Character.OTHER_PUNCTUATION,
    Character.MATH_SYMBOL, Character.CURRENCY_SYMBOL, Character.MODIFIER_SYMBOL, Character.OTHER_SYMBOL,
  ).map { it.toInt() }.toSet()

  /** Same as maskHit() in src/people/moderation/words.ts: NFKC, lowercase; Latin text is split into words and matched as whole words; for CJK, whitespace, punctuation and symbols are removed and then matched by containment */
  fun maskHit(words: JSONObject?, text: String): Boolean {
    if (words == null || text.isEmpty()) return false
    val n = java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFKC).lowercase(java.util.Locale.ROOT)
    val toks = mutableListOf<String>()
    val cur = StringBuilder()
    val sq = StringBuilder()
    var i = 0
    while (i < n.length) {
      val cp = n.codePointAt(i)
      val t = Character.getType(cp)
      if (t in LETTER_OR_NUMBER) cur.appendCodePoint(cp) else if (cur.isNotEmpty()) {
        toks.add(cur.toString())
        cur.setLength(0)
      }
      if (!(Character.isWhitespace(cp) || Character.isSpaceChar(cp) || t in PUNCT_OR_SYMBOL)) sq.appendCodePoint(cp)
      i += Character.charCount(cp)
    }
    if (cur.isNotEmpty()) toks.add(cur.toString())
    val padded = " " + toks.joinToString(" ") + " "
    val latin = words.optJSONArray("latin")
    for (j in 0 until (latin?.length() ?: 0)) {
      val w = latin!!.optString(j)
      if (w.isNotEmpty() && (padded.contains(" $w ") || (w.contains(' ') && padded.contains(" ${w.replace(" ", "")} ")))) return true
    }
    val cjk = words.optJSONArray("cjk")
    for (j in 0 until (cjk?.length() ?: 0)) {
      val w = cjk!!.optString(j)
      if (w.isNotEmpty() && sq.contains(w)) return true
    }
    return false
  }
}
