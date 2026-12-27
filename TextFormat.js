// Display formatting for agent replies, kept Qt-free so it can be unit tested
// under node (bridge/text-format.test.js) -- the same shape as TourModel.js.
//
// Everything here runs on UNTRUSTED text: the body is whatever the agent wrote.
// Qt's Markdown and HTML importers both load remote images, style sheets and
// backgrounds on render, with no user action, and a filter in front of them has
// to agree with their parsers about what is code -- it was passed four ways
// (#42, #279). So nothing the agent wrote reaches either parser as markup:
// richText() reads the Markdown itself and writes Qt RichText in which every
// tag is one of the constants below and every other character went through
// esc(). Conversation.qml binds the result as TextEdit.RichText.
//
// Not rendered, shown as written: raw HTML other than <br> and <kbd>, entities
// not in ENTITIES, reference links, images, setext headings, indented code,
// task boxes.

// Qt's HTML parser reads these four as markup. Applied to every text node and
// every attribute value.
function esc(text) {
  if (!/[&<>"]/.test(text)) return text
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

// The named entities replies use. Any other name is shown as typed.
var ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", shy: "\u00ad",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", bull: "\u2022", middot: "\u00b7",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", laquo: "\u00ab", raquo: "\u00bb",
  larr: "\u2190", uarr: "\u2191", rarr: "\u2192", darr: "\u2193", harr: "\u2194", rArr: "\u21d2", hArr: "\u21d4",
  copy: "\u00a9", reg: "\u00ae", trade: "\u2122", deg: "\u00b0", micro: "\u00b5", sect: "\u00a7", para: "\u00b6",
  euro: "\u20ac", pound: "\u00a3", yen: "\u00a5", cent: "\u00a2",
  times: "\u00d7", divide: "\u00f7", plusmn: "\u00b1", minus: "\u2212", ne: "\u2260", le: "\u2264", ge: "\u2265",
  asymp: "\u2248", infin: "\u221e", check: "\u2713", cross: "\u2717"
}

// A piece of text with its entities read once. What they stand for is text, so
// this runs after the structure is found and its result goes through esc().
function decode(text) {
  if (text.indexOf("&") < 0) return text
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,8}));/g, function(typed, decimal, hex, name) {
    if (name) return Object.prototype.hasOwnProperty.call(ENTITIES, name) ? ENTITIES[name] : typed
    var code = decimal ? parseInt(decimal, 10) : parseInt(hex, 16)
    // Control characters, halves of a pair and Qt's object character are dropped
    // or misread further on, so they stay as typed.
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffc || code > 0x10ffff) return typed
    return String.fromCodePoint(code)
  })
}

// What a backslash makes plain: ASCII punctuation.
var ESCAPABLE = /[!-\/:-@\[-`{-~]/

// The address a [label](target) stands for. In \&amp; the "&" is text and begins no entity.
function target(typed) {
  return typed.split(/(\\[!-\/:-@\[-`{-~])/).map(function(part, i) { return i % 2 ? part.charAt(1) : decode(part) }).join("")
}

// Only http and https may be handed to the desktop. The link target and its
// visible label are both agent-authored, so a label need not describe where it
// goes, and xdg-open dispatches any other scheme to a registered handler. This
// is the one rule for a click: richText writes an anchor for any target (the
// bridge's own resource line is a file:// link), and Qt never loads an href.
function openableLink(link) {
  return /^https?:\/\//i.test(String(link || ""))
}

var LIMIT = 2048   // longest link target or title read
var DEPTH = 8      // deepest nesting rendered, a quote counting twice (Qt indents it on both sides); deeper is plain text
var CELLS = 2000   // largest table drawn as one; Qt lays a table out slowly, and a larger one is shown as typed
// What ends a word but is no space, for the emphasis rule: ASCII, and the dashes and quotes of prose.
var PUNCTUATION = /[!-\/:-@\[-`{-~\u00a1\u00ab\u00b7\u00bb\u00bf\u2010-\u2027\u2030-\u205e]/
var TAG = { "*": "i", "_": "i", "**": "b", "__": "b", "~~": "s", "<kbd>": "code" }

// The end of the run of URL characters starting at i. An address with no <> also
// ends at Chinese and Japanese punctuation and closing quotes, which no space
// follows, at a ")" it did not open, and inside a [label at "]", or it would
// swallow the "](target)" after it.
var ANGLED = /[\s<>"]/, BARE = /[\s<>"\u201c\u201d\u3001\u3002\u3008-\u3011\u3014-\u301b\uff01\uff08\uff09\uff0c\uff1a\uff1b\uff1f]/
function urlEnd(text, i, ends, label) {
  for (var nested = 0; i < text.length; i++) {
    var c = text.charAt(i)
    if (ends.test(c) || (label && c === "]")) break
    if (c === "(") nested++
    else if (c === ")" && --nested < 0 && ends === BARE) break
  }
  return i
}

// Finds code spans in text: called with a backtick run's place and length, it
// returns the place of the run that closes it. Linear over the whole text.
function spans(text) {
  var ticks = null   // start positions of backtick runs, by run length
  return function(i, n) {
    if (!ticks) {
      ticks = {}
      for (var t = text.indexOf("`"); t >= 0; t = text.indexOf("`", t)) {
        var s = t
        while (text.charAt(t) === "`") t++
        ;(ticks[t - s] = ticks[t - s] || { at: [], next: 0 }).at.push(s)
      }
    }
    // A run cut short by an escape (\```) was never recorded: it closes nothing.
    var same = ticks[n] || { at: [], next: 0 }
    while (same.at[same.next] <= i) same.next++
    return same.at[same.next]
  }
}

// One paragraph's worth of inline Markdown. An opener is written as literal
// text and turned into its tag only when its closer is found, so anything left
// unclosed -- a partial reply while it streams -- stays as written.
function inline(text) {
  var out = [], stack = [], live = {}, buf = ""
  var anchors = []          // [open, close] places in out, in order
  var budget = text.length  // characters failed link targets may still read; keeps "[](" x n linear
  var span = spans(text)
  function flush() { if (buf !== "") { out.push(esc(decode(buf))); buf = "" } }
  // run and both are for stars and underscores: the length of the run, and
  // whether it could open as well as close. live counts openers alike in all three.
  function open(kind, run, both) {
    flush()
    var type = kind + (run % 3) + both
    if (!live[type]) live[type] = { kind: kind, run: run, both: both, count: 0 }
    live[type].count++
    stack.push({ kind: kind, at: out.length, type: type, deep: 0 })
    out.push(esc(kind))
  }
  // Whether openers of this type may end here. Markdown's rule of three keeps
  // the stars of **2*3** and of src/**/*.c apart.
  function fits(type, a, b, run, both) {
    var one = live[type]
    return (one.kind === a || one.kind === b)
      && !((one.both || both) && (one.run + run) % 3 === 0 && run % 3 !== 0)
  }
  // Pops to the nearest opener of one of the kinds; openers above it stay text.
  function close(a, b, run, both) {
    var any = false
    for (var type in live) any = any || (live[type].count > 0 && fits(type, a, b, run, both))
    if (!any) return null
    flush()
    var deep = 0
    for (;;) {
      var opener = stack.pop()
      live[opener.type].count--
      deep = opener.deep = Math.max(deep, opener.deep)
      if (fits(opener.type, a, b, run, both)) return opener
    }
  }
  // deep: how many tags the text since an opener has inside one another.
  function holds(deep) { if (stack.length) stack[stack.length - 1].deep = Math.max(stack[stack.length - 1].deep, deep) }
  // Writes the pair's tags. Qt lays nested tags out in quadratic time, so a pair around DEPTH others stays as typed.
  function wrap(opener, typed) {
    if (opener.deep < DEPTH) {
      out[opener.at] = "<" + TAG[opener.kind] + ">"
      out.push("</" + TAG[opener.kind] + ">")
      opener.deep++
    } else out.push(esc(typed))
    holds(opener.deep)
  }
  // Whether a [ is still open.
  function labels() { var one = live["[0false"]; return one !== undefined && one.count > 0 }
  // An address, as a link of its own. One over the cap is text: cut short it would open another page.
  function address(url) {
    flush()
    if (url.length > LIMIT) { out.push(esc(url)); return }
    anchors.push([out.length, out.length + 2])
    out.push('<a href="' + esc(url) + '">', esc(url), "</a>")
  }
  // A link holds no other link: Qt lays nested anchors out in quadratic time,
  // and [https://a](https://a) is one link, not two. The outer one wins.
  function unlink(from) {
    while (anchors.length && anchors[anchors.length - 1][0] > from) {
      var inner = anchors.pop()
      out[inner[0]] = out[inner[1]] = ""
    }
  }
  var special = /[\\\n`*_~\[\]<]|https?:\/\//gi
  var i = 0
  while (i < text.length) {
    // Jump over text that cannot start anything.
    special.lastIndex = i
    var found = special.exec(text)
    var at = found ? found.index : text.length
    buf += text.slice(i, at)
    i = at
    if (!found) break
    var c = text.charAt(i)
    if (c === "\\") {
      var next = text.charAt(i + 1)
      if (next === "\n") { flush(); out.push("<br/>"); i += 2; continue }
      // Written on its own: in \&lt; the "&" is text and begins no entity.
      if (ESCAPABLE.test(next)) { flush(); out.push(esc(next)); i += 2; continue }
    } else if (c === "\n") {
      // Two spaces before the line end are a hard break. Flushed per line, so
      // the text waiting in buf never grows past one line.
      var spaces = 0
      while (text.charAt(i - 1 - spaces) === " ") spaces++
      buf = buf.slice(0, buf.length - Math.min(spaces, buf.length))
      flush()
      out.push(spaces >= 2 ? "<br/>" : "\n")
      i++
      continue
    } else if (c === "`") {
      var n = 1
      while (text.charAt(i + n) === "`") n++
      var shut = span(i, n)
      if (shut !== undefined) {
        var code = text.slice(i + n, shut).replace(/\n/g, " ")
        if (/^ .* $/.test(code) && /[^ ]/.test(code)) code = code.slice(1, -1)
        flush()
        // Non-breaking spaces would keep the spaces too, but make one word that Qt lays out in quadratic time.
        out.push('<code style="white-space:pre-wrap">' + esc(code) + "</code>")
        i = shut + n
      } else { buf += text.substr(i, n); i += n }
      continue
    } else if (c === "*" || c === "_" || c === "~") {
      var run = 1
      while (text.charAt(i + run) === c) run++
      var before = i > 0 ? text.charAt(i - 1) : " "
      var after = text.charAt(i + run) || " "
      // Markdown's own rule, or f(**a) and g(**b) would lose their stars: after
      // punctuation and before a word a run only opens, and the other way round
      // it only closes. snake_case and 2 * 3 are not emphasis.
      var pointBefore = PUNCTUATION.test(before), pointAfter = PUNCTUATION.test(after)
      var opens = !/\s/.test(after) && (!pointAfter || pointBefore || /\s/.test(before))
      var closes = !/\s/.test(before) && (!pointBefore || pointAfter || /\s/.test(after))
      if (c === "_" && opens && closes) { opens = pointBefore; closes = pointAfter }
      var both = c !== "~" && opens && closes
      var left = c === "~" ? (run < 2 ? 0 : 2) : Math.min(run, 3)
      buf += text.substr(i, run - left)
      i += run
      while (left > 0) {
        var two = left >= 2 ? c + c : ""
        var opener = closes ? close(c === "~" ? "" : c, two, run, both) : null
        if (opener) {
          wrap(opener, opener.kind)
          left -= opener.kind.length
        } else if (opens) {
          open(two || c, run, both)
          left -= two ? 2 : 1
        } else { buf += c; left-- }
      }
      continue
    } else if (c === "[" && text.charAt(i - 1) !== "!") {
      // ![label](target) is a picture, and the only picture is the bridge's line: shown as typed.
      open("[", 0, false)
      i++
      continue
    } else if (c === "]" && labels() && text.charAt(i + 1) === "(" && budget > 0) {
      // [label](target) or [label](<target> "title"); the title is dropped.
      var from = text.charAt(i + 2) === "<" ? i + 3 : i + 2
      var to = from, depth = 0
      var stop = Math.min(text.length, from + LIMIT)
      for (; to < stop; to++) {
        var d = text.charAt(to)
        if (d === "\\" && ESCAPABLE.test(text.charAt(to + 1))) { to++; continue }
        if (/\s/.test(d) || d === "<" || d === ">" || (d === ")" && depth === 0)) break
        if (d === "(") depth++
        else if (d === ")") depth--
      }
      var end = to, read = to - from
      if (from === i + 3) end = text.charAt(end) === ">" ? end + 1 : -1
      if (end > 0 && text.charAt(end) === " " && text.charAt(end + 1) === '"') {
        var quote = text.substr(end + 2, LIMIT).indexOf('"')
        end = quote < 0 ? -1 : end + 2 + quote + 1
        read += LIMIT
      }
      if (end > 0 && text.charAt(end) === ")" && to > from) {
        var label = close("[", "", 0, false)
        holds(label.deep)
        unlink(label.at)
        out[label.at] = '<a href="' + esc(target(text.slice(from, to))) + '">'
        anchors.push([label.at, out.length])
        out.push("</a>")
        i = end + 1
        continue
      }
      budget -= read + 1
    } else if (c === "<") {
      // The two tags replies use for keys and for a line break in a table cell.
      var tag = /^<(br ?\/?|kbd|\/kbd)>/i.exec(text.substr(i, 7))
      var name = tag ? tag[1].toLowerCase() : ""
      if (name === "kbd") { open("<kbd>", 0, false); i += 5; continue }
      if (name === "/kbd") {
        var key = close("<kbd>", "", 0, false)
        if (key) { wrap(key, tag[0]); i += 6; continue }
      } else if (tag) { flush(); out.push("<br/>"); i += tag[0].length; continue }
      var close1 = openableLink(text.substr(i + 1, 8)) ? urlEnd(text, i + 1, ANGLED) : -1
      if (text.charAt(close1) === ">" && close1 - i - 1 <= LIMIT) {
        address(text.slice(i + 1, close1))
        i = close1 + 1
        continue
      }
    } else if (found[0].length > 1 && !/[0-9A-Za-z]/.test(text.charAt(i - 1))) {
      var last = urlEnd(text, i, BARE, labels())
      // Trailing punctuation belongs to the sentence, not the address.
      while (/[.,;:!?'*_~\u2019\u00bb\u2026]/.test(text.charAt(last - 1))) last--
      address(text.slice(i, last))
      i = last
      continue
    }
    buf += c
    i++
  }
  flush()
  return out.join("")
}

var FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/
var HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/
var RULE = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/
var QUOTE = /^ {0,3}> ?/
var ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])( +|$)/
// The one picture line the bridge writes (media.js image()): a file it saved
// itself, named by hash, directly in the image directory. Charts use
// chart-<hash>.svg so an old agent SVG under <hash>.svg is never drawn (#279).
var PICTURE = /^!\[[^\[\]]*\]\(file:\/\/(.*)\/(?:[0-9a-f]{16}\.(?:png|jpg|webp|gif)|chart-[0-9a-f]{16}\.svg)\)$/

// The spaces and the list and quote markers a line begins with, tabs written as
// spaces up to every fourth column, and what follows them. Stops at limit columns.
function lead(line, limit) {
  var head = "", i = 0
  while (i < line.length && head.length < limit) {
    var c = line.charAt(i)
    var marker = c === "\t" ? null : /^(?:[ >]|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$))/.exec(line.substr(i, 11))
    if (c !== "\t" && !marker) break
    head += marker ? marker[0] : "    ".slice(head.length % 4)
    i += marker ? marker[0].length : 1
  }
  return { head: head, rest: line.slice(i) }
}

// Lines whose indentation is spaces only, so blocks() counts columns by length.
// In fenced code only the fence's own indentation changes: a Makefile keeps its tabs.
function untab(lines) {
  var mark = "", column = 0   // the open fence, and where it began
  return lines.map(function(line) {
    var at
    if (mark) {
      at = lead(line, column)
      var closed = shuts(at.head.slice(column) + at.rest, mark)
      if (closed) mark = ""
      // Text further left has left the item, and the code with it.
      if (closed || at.head.length >= column || blank(line)) return at.head + at.rest
    }
    at = lead(line, Infinity)
    var opened = fence(at.rest)
    mark = opened ? opened[2] : ""
    column = at.head.length
    return at.head + at.rest
  })
}

function blank(line) { return line.trim() === "" }
function indent(line) { return line.length - line.replace(/^ +/, "").length }

// A table row's cells, split on every | not written as \| and not in a code span.
function cells(line) {
  var row = line.trim()
  if (row.charAt(0) === "|") row = row.slice(1)
  var out = [], cell = "", span = spans(row)
  for (var i = 0; i < row.length; i++) {
    var c = row.charAt(i)
    if (c === "`") {
      var n = 1
      while (row.charAt(i + n) === "`") n++
      var shut = span(i, n)
      var end = shut === undefined ? i + n : shut + n
      cell += row.slice(i, end).replace(/\\\|/g, "|")
      i = end - 1
      continue
    }
    if (c === "\\" && row.charAt(i + 1) === "`") { cell += "\\`"; i++; continue }   // an escaped mark opens no span
    if (c === "\\" && row.charAt(i + 1) === "|") { cell += "|"; i++ }
    else if (c === "|") { out.push(cell.trim()); cell = "" }
    else cell += c
  }
  if (cell.trim() !== "") out.push(cell.trim())
  return out
}

// The alignments of a |---|:--:| line, or null when the line is not one.
function alignments(line) {
  if (line === undefined || line.indexOf("-") < 0) return null
  var out = cells(line)
  for (var i = 0; i < out.length; i++) {
    if (!/^:?-+:?$/.test(out[i])) return null
    var right = out[i].charAt(out[i].length - 1) === ":"
    out[i] = out[i].charAt(0) === ":" ? (right ? ' align="center"' : ' align="left"') : (right ? ' align="right"' : "")
  }
  return out.length ? out : null
}

// The match when the line opens fenced code.
function fence(line) {
  var f = FENCE.exec(line)
  return f && !(f[2].charAt(0) === "`" && f[3].indexOf("`") >= 0) ? f : null
}

// Whether the line closes the code that mark opened.
function shuts(line, mark) {
  var f = FENCE.exec(line)
  return f !== null && f[2].charAt(0) === mark.charAt(0) && f[2].length >= mark.length && blank(f[3])
}

// Reads the lines of one list item in turn. True when the last one read is
// paragraph text, which a line indented less than the item then goes on with.
function wraps() {
  var mark = "", column = 0   // the open fence, and where its container's text begins
  return function(line) {
    if (mark && !blank(line) && indent(line) < column) mark = ""
    if (mark) {
      if (shuts(line.slice(column), mark)) mark = ""
      return false
    }
    // Past the markers of the lists and quotes inside the item; no more than are drawn.
    var start = /^(?: *(?:>|(?:[-*+]|\d{1,9}[.)])(?= |$)) ?){0,8}/.exec(line)[0].length
    var rest = line.slice(start)
    var opened = fence(rest)
    if (opened) { mark = opened[2]; column = start }
    return !opened && !blank(rest) && !HEADING.test(rest) && !RULE.test(rest) && !/^ *\|/.test(rest)
  }
}

function blocks(lines, root, depth, tight) {
  var out = []
  var nest = depth < DEPTH
  // Each block's test, shared by the loop below and by starts(), so a paragraph
  // ends only where another block really begins.
  function picture(line) {
    var p = PICTURE.exec(line.trim())
    return p !== null && root !== "" && p[1] === root
  }
  function table(i) {
    var align = lines[i].indexOf("|") >= 0 ? alignments(lines[i + 1]) : null
    return align && cells(lines[i]).length === align.length ? align : null
  }
  function starts(i) {
    var line = lines[i]
    // Inside a paragraph "2019." and "-" are text: only an item with words,
    // numbered 1 if numbered, begins a list there.
    var item = nest ? ITEM.exec(line) : null
    return fence(line) || HEADING.test(line) || RULE.test(line) || picture(line)
      || (nest && QUOTE.test(line))
      || (item && line.length > item[0].length && (item[3] === undefined || Number(item[3]) === 1))
      || table(i)
  }
  var i = 0
  while (i < lines.length) {
    var line = lines[i]
    var m
    if (blank(line)) { i++; continue }

    if ((m = fence(line))) {
      var code = []
      for (i++; i < lines.length; i++) {
        if (shuts(lines[i], m[2])) { i++; break }
        code.push(lines[i].slice(Math.min(indent(lines[i]), m[1].length)))
      }
      out.push("<pre>" + esc(code.join("\n")) + "</pre>")
      continue
    }

    if ((m = HEADING.exec(line))) {
      var title = (m[2] || "").trim()
      var cut = title.length
      while (cut > 0 && title.charAt(cut - 1) === "#") cut--
      if (cut === 0 || title.charAt(cut - 1) === " ") title = title.slice(0, cut).trim()
      out.push("<h" + m[1].length + ">" + inline(title) + "</h" + m[1].length + ">")
      i++
      continue
    }

    if (RULE.test(line)) { out.push("<hr/>"); i++; continue }

    if (picture(line)) {
      var source = line.trim()
      out.push('<p><img src="' + esc(source.slice(source.indexOf("](") + 2, -1)) + '"/></p>')
      i++
      continue
    }

    if (nest && QUOTE.test(line)) {
      var quoted = []
      for (; i < lines.length && QUOTE.test(lines[i]); i++) quoted.push(lines[i].replace(QUOTE, ""))
      out.push("<blockquote>" + blocks(quoted, root, depth + 2, false) + "</blockquote>")
      continue
    }

    if (nest && (m = ITEM.exec(line))) {
      var ordered = m[3] !== undefined
      var items = [], loose = false
      for (;;) {
        var width = m[4] === "" || m[4].length > 4 ? m[1].length + m[2].length + 1 : m[0].length
        var body = [lines[i].slice(width)]
        var read = wraps(), open = read(body[0])
        for (i++; i < lines.length; i++) {
          if (blank(lines[i])) {
            var after = i
            while (after < lines.length && blank(lines[after])) after++
            if (after === lines.length || indent(lines[after]) < width) break
            for (; i < after; i++) body.push("")
            loose = true
          }
          if (indent(lines[i]) < width) {
            if (!open || ITEM.test(lines[i]) || starts(i)) break
            body.push(lines[i].replace(/^ +/, ""))
            continue
          }
          body.push(lines[i].slice(width))
          open = read(body[body.length - 1])
        }
        items.push(body)
        var nextItem = i
        while (nextItem < lines.length && blank(lines[nextItem])) nextItem++
        m = nextItem < lines.length && !RULE.test(lines[nextItem]) ? ITEM.exec(lines[nextItem]) : null
        if (!m || (m[3] !== undefined) !== ordered) break
        if (nextItem > i) loose = true
        i = nextItem
      }
      var list = ordered ? "ol" : "ul"
      var first = ITEM.exec(line)[3]
      out.push("<" + list + (ordered && Number(first) !== 1 ? ' start="' + Number(first) + '"' : "") + ">")
      for (var k = 0; k < items.length; k++)
        out.push("<li>" + blocks(items[k], root, depth + 1, !loose) + "</li>")
      out.push("</" + list + ">")
      continue
    }

    var align = table(i)
    if (align) {
      var rows = [cells(line)], top = i
      for (i += 2; i < lines.length && !blank(lines[i]) && lines[i].indexOf("|") >= 0; i++) rows.push(cells(lines[i]))
      if (rows.length * align.length > CELLS) { out.push("<pre>" + esc(lines.slice(top, i).join("\n")) + "</pre>"); continue }
      out.push('<table border="1" cellspacing="0" cellpadding="4" style="border-collapse:collapse">')
      for (var r = 0; r < rows.length; r++) {
        var cell = r === 0 ? "th" : "td"
        out.push("<tr>")
        for (var col = 0; col < align.length; col++)
          out.push("<" + cell + align[col] + ">" + inline(rows[r][col] || "") + "</" + cell + ">")
        out.push("</tr>")
      }
      out.push("</table>")
      continue
    }

    // Indented code, as typed: as a paragraph its lines would run together.
    if (indent(line) >= 4) {
      var typed = i
      for (i++; i < lines.length && (blank(lines[i]) || indent(lines[i]) >= 4); i++) {}
      while (blank(lines[i - 1])) i--
      out.push("<pre>" + esc(lines.slice(typed, i).join("\n")) + "</pre>")
      continue
    }

    var text = [line.replace(/^[ \t]+/, "")]
    for (i++; i < lines.length && !blank(lines[i]) && !starts(i); i++) text.push(lines[i].replace(/^[ \t]+/, ""))
    out.push(tight ? inline(text.join("\n")) : "<p>" + inline(text.join("\n")) + "</p>")
  }
  return out.join("")
}

// A reply as Qt RichText. root is the bridge's image directory; "" shows no
// picture at all.
function richText(text, root) {
  var value = String(text || "").replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ufffc]/g, "")
  var lines = value.split("\n")
  return blocks(value.indexOf("\t") < 0 ? lines : untab(lines), typeof root === "string" ? root : "", 0, false)
}

if (typeof module !== "undefined") {
  module.exports = {
    richText: richText,
    openableLink: openableLink
  }
}
