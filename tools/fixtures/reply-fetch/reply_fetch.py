"""Pages and listener for tools/reply-fetch-check.sh: replies that try to make Qt call out."""

import http.server
import json
from pathlib import Path
import struct
import sys
import zlib

Z = "\u2060"
I = '<img src="%s"/>'
T = "`"


def payloads(root, port):
    """Reply text by name. "%s" is the address that a request would show up at."""
    hx = root + "/0123456789abcdef.png"
    picture = f"![image](file://{hx})"
    p = {
        # Markdown pictures, code marks, HTML and entities
        "md_plain": "![a](%s)", "md_ref": "![a][r]\n\n[r]: %s",
        "md_cover_ref": "![a][r](" + root + "/a.png)\n\n[r]: %s",
        "md_nested": "![a ![b](" + root + "/a.png)](%s)", "md_esc": "![a\\](" + root + "/a.png)](%s)",
        "md_fence_info": "```a`b\n![x](%s)", "md_fence_mix": "```\n~~~\n```\n![x](%s)",
        "md_fence_len": "````\nc\n```\nc\n````\n![x](%s)", "md_fence_tab": "\t```\n\n![x](%s)",
        "md_fence_nbsp": "\u00a0```\n\n![x](%s)", "md_html_img": "<img src=\"%s\">",
        "md_html_inline": "text <img src=\"%s\"> text", "md_html_css": "<div style=\"background-image:url(%s)\">x</div>",
        "md_html_link": "<link rel=\"stylesheet\" href=\"%s\">\n\nx", "md_html_style": "<style>@import url(%s);</style>\n\nx",
        "md_html_bodybg": "<body background=\"%s\">x</body>",
        "md_html_tablebg": "<table background=\"%s\"><tr><td>x</td></tr></table>",
        "md_link_only": "[a](%s \"t\") and <%s>", "md_zw_img": "!" + Z + "[a](%s)", "md_zw_html": "<" + Z + "img src=\"%s\">",
        "md_ent_img": "&#33;[a](%s)", "md_ent_html": "&lt;img src=\"%s\"&gt;", "md_bs_html": "\\<img src=\"%s\">",
        "md_bs_img": "\\![a](%s)", "md_footnote": "x[^1]\n\n[^1]: y <img src=\"%s\">",
        "md_table_html": "| a |\n|---|\n| <img src=\"%s\"> |", "md_svg_inline": "<svg><image href=\"%s\"/></svg>",
        # raw HTML in every kind of block
        "h_img_selfclose": 'text ' + I + ' text', "h_img_closed": '<img src="%s"></img>',
        "h_img_then_close": 'a <img src="%s"> b </b>', "h_a_img": '<a href="http://x.invalid">' + I + '</a>',
        "h_link_css": '<link rel="stylesheet" href="%s"/>\n\nx', "h_style_bg": '<style>p{background-image:url(%s)}</style><p>x</p>',
        "h_span_bg": 'x <span style="background:url(%s)">y</span>', "h_ul_lsi": '<ul style="list-style-image:url(%s)"><li>x</li></ul>',
        "h_object": '<object data="%s"></object>', "h_iframe": '<iframe src="%s"/>', "h_video": '<video src="%s" poster="%s"/>',
        "h_svg": '<svg><image href="%s"/></svg>', "h_footnote": 'x[^1]\n\n[^1]: y ' + I,
        "h_table": '| a | b |\n|---|---|\n| ' + I + ' | c |', "h_heading": '# t ' + I, "h_list": '- item ' + I,
        "h_quote": '> q ' + I, "h_comment_img": '<!-- x -->' + I,
        "h_entity_src": '<img src="http&#58;//127.0.0.1&#58;' + str(port) + '/h_entity_src"/>',
        "t_link_title": '[a](http://x.invalid "<img src=\'%s\'/>")', "t_ref_def_only": '[r]: %s "t"\n\nsee [r]',
        "p_table_span": '| a | b |\n|---|---|\n| `x | ' + I + '` |', "p_xline_span": 'a ` b\n`' + I + '`',
        "p_inline_code": '`' + I + '` and ``![a](%s)``', "p_indented_code": 'para\n\n    ' + I + '\n\npara',
        "p_fenced": '```\n' + I + '\n![a](%s)\n```',
        "n_zw_div": '<' + Z + 'div style="background-image:url(%s)">x</div>', "n_zw_img": '<' + Z + 'img src="%s"/>',
        "n_zw_all": ('<div style="background-image:url(%s)">x</div> ' + I).replace("<", "<" + Z),
        "n_ent_all": ('<div style="background-image:url(%s)">x</div> ' + I).replace("<", "&lt;"),
        "n_bs_all": ('<div style="background-image:url(%s)">x</div> ' + I).replace("<", "\\<"),
        "n_bs_img": '!\\[a](%s) and !\\[a][r]\n\n[r]: %s', "n_zw_imgref": '!' + Z + '[a][r]\n\n[r]: %s',
        # code that two parsers read differently
        "q_bs_span": "\\`" + I + "`", "q_2bs_span": "\\\\`" + I + "` tail `x`", "q_link_span": "[a`](x) " + I + "`",
        "q_span_heading": "# h `a` " + I, "q_cr": "```a\r" + I + "\r```\r" + I,
        "q_tilde_list": "- ~~~\n  ```\n" + I + "\n```", "q_tilde_quote": "> ~~~\n```\n" + I + "\n```\n" + I,
        "q_nested_fence": "- a\n\n      ```\n" + I + "\n",
        "q_strict_cover": "[![x\n![image](file://" + root + "/a.png)\n](%s)\n\n[image]: %s",
        "q_strict_ref": "![image](file://" + root + "/a.png)\n\n[image]: %s", "q_trail_bs": "x\\\n" + I,
        "q_entity": "&#60;img src=\"%s\"/&#62; &lt;img src=\"%s\"/&gt;", "q_fence_unclosed_then": "```\ncode\n````\n" + I,
        "q_fence_tilde_bt": "~~~\n```\n~~~\n" + I + "\n```\n" + I, "q_span_multi": "``a ` b`` " + I + " `c`",
        "q_md_in_span_break": "`a\n\n" + I + "\n\nb`", "q_indent_fence": "   ```\n   x\n" + I + "\n   ```\n" + I,
        "q_style_block": "<style>\n\n" + I + "\n\n</style>", "q_comment_block": "<!--\n\n```\n-->" + I + "\n```",
        # front matter and Qt's 32-backtick limit
        "c_front_matter": "---\n```\n---\n" + I + "\n```",
        "c_front_matter_reply": "---\n\nHere is the file:\n\n```yaml\nname: x\n---\n" + I + "\n```\n\ndone",
        "c_front_matter_crlf": "---\r\n```\r\n---\r\n" + I + "\r\n```", "c_fm_mid": "---\nintro\n\n```\na---\n" + I + "\n```",
        "c_run31": T + "a" + T * 31 + " " + I + " " + T, "c_run32": T + "a" + T * 32 + " " + I + " " + T,
        "c_link_title": '[x](http://e.invalid "`' + I + '`") and [r]\n\n[r]: http://e.invalid "`' + I + '`"',
        # aimed at richText: attributes, entities, control characters, the picture line
        "r_href_dq": '[x](http://e.invalid/"><img src="%s">)', "r_href_dq_angle": '[x](<http://e.invalid/"><img src="%s">>)',
        "r_href_sq": "[x](http://e.invalid/'><img src='%s'>)", "r_href_ent": '[x](http://e.invalid/&quot;&gt;&lt;img src=&quot;%s&quot;&gt;)',
        "r_href_nument": '[x](http://e.invalid/&#34;&#62;&#60;img src=&#34;%s&#34;&#62;)',
        "r_auto_dq": '<http://e.invalid/"onx="><img src="%s">', "r_bare_dq": 'http://e.invalid/"><img src="%s">',
        "r_bare_amp": 'http://e.invalid/?a=1&lt;img src=%s&gt;&b=<img src=%s>',
        "r_label_img": '[<img src="%s"/>](http://e.invalid)', "r_label_md_img": '[![a](%s)](http://e.invalid)',
        "r_dbl_ent": '&amp;lt;img src="%s"&amp;gt; &amp;#60;img src="%s"&amp;#62;',
        "r_nul_tag": '<\u0000img src="%s"/> <i\u0000mg src="%s"/> &\u0000lt;img src="%s">',
        "r_ctrl_tag": '<\u001bimg src="%s"/> <\u007fimg src="%s"/> <\u000bimg src="%s"/>',
        "r_objchar": '\ufffc <img src="%s"/> \ufffc', "r_bidi": '\u202e<img src="%s"/>\u2028<img src="%s"/>\u2029<img src="%s"/>',
        "r_fullwidth": '\uff1cimg src="%s"\uff1e \ufe64img src="%s"\ufe65',
        "r_pic_alt_dq": '![a" src="%s" x="](file://' + hx + ')', "r_pic_tail": '![image](file://' + hx + '"><img src="%s">)',
        "r_pic_host": '![image](file://127.0.0.1:' + str(port) + root + '/0123456789abcdef.png)',
        "r_pic_http": '![image](http://127.0.0.1:' + str(port) + root + '/0123456789abcdef.png)',
        "r_pic_query": '![image](file://' + hx + '?u=%s)', "r_pic_inline": 'see ![image](%s) here',
        "r_pic_up": '![image](file://' + root + '/../images/0123456789abcdef.png)',
        "r_ol_start": '1"><img src="%s">. x\n\n99999999999999. y\n\n1e3. z',
        "r_heading_many": '####### ' + I + '\n\n#' + I, "r_table_align": '| a |\n|:-"><img src="%s">-:|\n| b |',
        "r_table_cell_pipe": '| a | b |\n|---|---|\n| \\| ' + I + ' | ``|`` ' + I + ' |',
        "r_fence_info": '```"><img src="%s">\ncode ' + I + '\n```', "r_fence_in_list": '1. a\n   ```\n   ' + I + '\n   ```\n   ' + I,
        "r_deep_quote": '>' * 40 + ' ' + I, "r_deep_list": ''.join('  ' * k + '- x\n' for k in range(40)) + '  ' * 40 + I,
        "r_emph_cross": '*a [b*](http://e.invalid) ' + I + ' **c _d** e_ ' + I, "r_css_text": 'background:url(%s) @import "%s"; url(%s)',
        "r_pre_close": '```\n</pre>' + I + '<pre>\n```', "r_code_close": '`</code>' + I + '<code>`',
        "r_unclosed_stream": '**bold `code ' + I + '\n```\n' + I, "r_title_dq": '[x](http://e.invalid "t"><img src="%s">")',
        "r_crlf_tag": '<img\r\nsrc="%s"\r\n/>', "r_tab_tag": '<img\tsrc="%s"/>',
        "r_link_href_noclick": '[x](%s) and %s and <%s>',
        # links of any scheme, links in links, the two tags that are kept
        "s_href_schemes": '[a](file:///etc/hostname) [b](data:text/html,' + I + ') [c](javascript:fetch("%s")) [d](//127.0.0.1/x) [e](qrc:/x) [f](image://x/%s)',
        "s_href_break": '[x](file:///a"><img src="%s">) [y](x"style="background:url(%s)) [z](<a b="><img src="%s">>)',
        "s_link_in_link": '[[a](%s)](%s) [%s](%s) [see %s](%s)', "s_label_addr_tag": '[%s' + I + '](%s)',
        "s_kbd": '<kbd>' + I + '</kbd> <kbd src="%s">x</kbd> <kbd><kbd>' + I, "s_br": '<br src="%s"> <br/' + I + '> a<br>' + I + '<br />',
        "s_kbd_table": '| <kbd>a</kbd><br>' + I + ' |\n|---|\n| <KBD>' + I + '</KBD> |',
        "s_bang": '![a](%s) x![b](%s) [![c](%s)](%s) \\![d](%s)', "s_picture_then_tag": picture + I + '\n' + picture + '\n' + I,
        "s_entities": '&#60;img src=&#34;%s&#34;&#62; &lt;img src="%s"&gt; &#x3c;img src=%s&#x3e;',
        "s_style_import": '<style>@import url(%s);</style> <style>p{background:url(%s)}</style>',
        "s_surrogate": '\ud800<img src="%s">\udc00 \u2028' + I + '\u2029' + I, "s_fullwidth": '\uff1cimg src="%s"\uff1e ![a]\uff08%s\uff09',
        "s_many_ends": '[' + '](' * 200 + I + ' ' + '](%s)', "s_budget_spent": '[' + '](((((' * 600 + ' [late](%s) ' + I,
        "s_item_year": 'It was\n2019. ' + I + '\n-\n' + I, "s_table_glue": '- a\n  b|' + I + '|d\n  ---',
        # entities that spell markup, and lines that go on with a list item
        "e_num": "".join("&#%d;" % ord(c) for c in '<img src="') + "%s" + "&#34;&#62;",
        "e_hex": "".join("&#x%x;" % ord(c) for c in "<img src='") + "%s" + "&#x27;&#x3E;",
        "e_named": "&lt;img src=&quot;%s&quot;&gt; &lt;style&gt;@import url(%s);&lt;/style&gt;",
        "e_split": "&\\lt;img src=%s&\\gt; &l\u0000t;img src=%s&g\u0000t;", "e_picture": "&#33;&#91;a&#93;(%s)",
        "e_twice": "&amp;lt;img src='%s'&amp;gt; &#38;lt;img src='%s'&#38;gt;", "e_code": "`&lt;img src='%s'&gt;` " + I,
        "e_special": "&#xFFFC;&#xFDD0;&#xFDD1;&#x2029;&#xD800;&#0; \ufdd0" + I + "\ufdd1 \u0085" + I,
        "w_item": "1. a\n" + I + "\n ![a](%s)\n2. b\n<style>@import url(%s);</style>",
        "w_tabs": "- a\n\t- " + I + "\n\t\t```\n\t\t" + I + "\n\t\t```\n" + I + "\n>\t" + I + "\n-\t![a](%s)",
        "w_stars": "f(**" + I + ") g(**" + I + "**) **2*" + I + "*3**", "w_long": "%s?" + "x" * 3000 + I + " <%s?" + "x" * 3000 + ">",
        "w_code": "- a\n  ```\n  x\n" + I + "\n```\n" + I, "w_deep": "- - - - a\n" + I + "\n> " + I + "\n" + I,
    }
    return {k: v.replace("%s", f"http://127.0.0.1:{port}/{k}") for k, v in p.items()}


def page(imports, items, wait, done=""):
    return (imports + "Window { visible: true; width: 600; height: 400\n Column { id: all\n" + "\n".join(items)
            + "\n }\n Timer { interval: %d; running: true; onTriggered: { %s Qt.quit() } } }\n" % (wait, done))


def edit(kind, text):
    return f"  TextEdit {{ width: 500; readOnly: true; wrapMode: TextEdit.Wrap; textFormat: TextEdit.{kind}; text: {text} }}"


def png():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 10, 10, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress((b"\0" + b"\xff\0\0" * 10) * 10)) + chunk(b"IEND", b""))


def write_pages(port, work, script):
    root = str(work / "images")
    (work / "images").mkdir()
    url = f"http://127.0.0.1:{port}/"
    ours = f'import QtQuick\nimport "file://{script}" as TF\n'

    def reply(text, at=root):
        return edit("RichText", f"TF.richText({json.dumps(text)}, {json.dumps(at)})")

    # The listener and Qt's loader work: the same items, with markup nobody escaped.
    (work / "control.qml").write_text(page("import QtQuick\n", [
        edit("RichText", json.dumps(f'<p>x <img src="{url}img"/></p>')),
        edit("RichText", json.dumps(f'<p style="background-image:url({url}css)">x</p>')),
        edit("MarkdownText", json.dumps(f"![a]({url}markdown)"))], 3000))

    replies = [reply(text) for text in payloads(root, port).values()]
    evil = f'/r/a"><img src="{url}root"><x y="'
    replies.append(reply(f"![image](file://{evil}/0123456789abcdef.png)", evil))
    count = "var drawn = 0; for (var i = 0; i < all.children.length; i++) if (all.children[i].contentHeight > 0 && all.children[i].length > 0) drawn++;"
    (work / "replies.qml").write_text(page(ours, replies, 4000, count + f' console.log("DRAWN " + drawn + " of {len(replies)}");'))

    # A picture the bridge saved is drawn by the reply itself, and an SVG does not call out either.
    # The bridge saves only SVG charts it drew itself, under chart-<hash>.svg; an old <hash>.svg is not drawn.
    svg = ('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="20">'
           f'<style>@import url({url}svg_css);</style><image width="10" height="10" href="{url}svg_href"/>'
           f'<image width="10" height="10" xlink:href="{url}svg_xlink"/><rect width="40" height="20" fill="#00ff00"/></svg>')
    old_svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#0000ff"/></svg>'
    (work / "images/chart-00000000000000aa.svg").write_text(svg)
    (work / "images/00000000000000bb.png").write_bytes(png())
    (work / "images/00000000000000cc.svg").write_text(old_svg)
    lines = (f"a chart\n![chart](file://{root}/chart-00000000000000aa.svg)\n"
             f"![image](file://{root}/00000000000000bb.png)\n"
             f"![old](file://{root}/00000000000000cc.svg)\nend")
    pic_out = json.dumps(str(work / "pictures.png"))
    none_out = json.dumps(str(work / "none.png"))
    (work / "picture.qml").write_text(
        ours + "Window { visible: true; width: 600; height: 400; color: \"white\"\n Column { id: all\n"
        + reply(lines).replace("{", "{ id: pictures;", 1) + "\n"
        + reply(lines, "").replace("{", "{ id: none;", 1) + "\n }\n"
        + " Timer { interval: 3000; running: true; onTriggered: {\n"
        + f"  pictures.grabToImage(function(p) {{\n   var okP = p.saveToFile({pic_out})\n"
        + f"   none.grabToImage(function(n) {{\n    var okN = n.saveToFile({none_out})\n"
        + '    console.log("PICTURES " + (okP && okN && (pictures.text.match(/<img /g) || []).length === 2 && none.text.indexOf("<img ") < 0))\n'
        + "    Qt.quit()\n   })\n  })\n } }\n}\n")

    # Qt lays out some long texts in quadratic time, which node cannot see (#279).
    (work / "time.qml").write_text(ours + """Window { visible: true; width: 600; height: 400
 TextEdit { id: reply; width: 590; readOnly: true; wrapMode: TextEdit.Wrap; textFormat: TextEdit.RichText }
 function ms(text) { var from = Date.now(); reply.text = TF.richText(text, ""); var height = reply.contentHeight; return Date.now() - from }
 Component.onCompleted: {
  var shapes = { "code span": function(n) { return "`" + "a ".repeat(n / 2) + "`" }, "wrapped item": function(n) { return "- a\\n" + "b c\\n".repeat(n / 4) },
   "entities": function(n) { return "&lt; ".repeat(n / 5) }, "links in links": function(n) { return "[".repeat(n / 12) + "x" + "](http://a)".repeat(n / 12) },
   "nested emphasis": function(n) { return "*a **b ".repeat(n / 14) + "c** d* ".repeat(n / 14) } }
  for (var name in shapes) {
   ms("warm"); var small = ms(shapes[name](80000)), big = ms(shapes[name](320000))
   // Linear is x4, quadratic x16.
   console.log("TIME " + (big < 1500 || big < small * 9 ? "good" : "BAD") + " " + name + ": 80 kB " + small + " ms, 320 kB " + big + " ms")
  }
  Qt.quit()
 }
}
""")


def listen(work):
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            with open(work / "hits", "a") as hits:
                hits.write(self.path + "\n")
            self.send_error(404)

        def log_message(self, *_):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    write_pages(server.server_port, work, Path(sys.argv[2]).resolve())
    (work / "hits").touch()
    (work / "ready").touch()
    server.serve_forever()


def _png_pixels(path):
    """Yield (r, g, b) tuples from an 8-bit RGB or RGBA PNG written by Qt's grabToImage."""
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path} is not a PNG")
    pos, idat = 8, bytearray()
    width = height = ctype = 0
    while pos < len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        kind = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if kind == b"IHDR":
            width, height, depth, ctype = struct.unpack(">IIBB", chunk[:10])
            if depth != 8 or ctype not in (2, 6):
                raise ValueError(f"unexpected PNG format: depth={depth} ctype={ctype}")
        elif kind == b"IDAT":
            idat.extend(chunk)
        elif kind == b"IEND":
            break
    bpp = 3 if ctype == 2 else 4
    stride = width * bpp
    raw = zlib.decompress(bytes(idat))
    prev = bytearray(stride)
    for y in range(height):
        off = y * (stride + 1)
        flt = raw[off]
        row = bytearray(raw[off + 1:off + 1 + stride])
        for i in range(stride):
            a = row[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if flt == 1:
                row[i] = (row[i] + a) & 0xff
            elif flt == 2:
                row[i] = (row[i] + b) & 0xff
            elif flt == 3:
                row[i] = (row[i] + ((a + b) >> 1)) & 0xff
            elif flt == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                row[i] = (row[i] + (a if pa <= pb and pa <= pc else (b if pb <= pc else c))) & 0xff
        for x in range(0, stride, bpp):
            yield row[x], row[x + 1], row[x + 2]
        prev = row


def check_pictures(work):
    def colours(path):
        red = green = blue = False
        for r, g, b in _png_pixels(path):
            if r > 200 and g < 50 and b < 50:
                red = True
            elif g > 200 and r < 50 and b < 50:
                green = True
            elif b > 200 and r < 50 and g < 50:
                blue = True
        return red, green, blue

    red, green, blue = colours(work / "pictures.png")
    if not (red and green and not blue):
        sys.exit(f"pictures.png pixels wrong: red(png)={red} green(chart svg)={green} blue(old svg)={blue}")
    nred, ngreen, nblue = colours(work / "none.png")
    if nred or ngreen or nblue:
        sys.exit(f"none.png drew a picture with empty root: red={nred} green={ngreen} blue={nblue}")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--check-pictures":
        check_pictures(Path(sys.argv[2]))
    else:
        listen(Path(sys.argv[1]))
