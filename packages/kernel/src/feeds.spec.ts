/**
 * Tests for reading a feed.
 *
 * The fixtures are cut from the three feeds this actually reads — a YouTube channel, the DEÜ news
 * site and an Atom query result — because the interesting differences between RSS and Atom are the
 * ones nobody writes down: where the link lives, whether the id is a `guid` or an `id`, and how
 * much HTML a WordPress description carries.
 *
 * The last two tests are the reason this is a scanner rather than a parser.
 */

import { describe, it, expect } from 'vitest';
import { parseFeed } from './feeds.ts';

/** youtube.com/feeds/videos.xml?channel_id=… — trimmed to two entries. */
const YOUTUBE = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <link rel="self" href="http://www.youtube.com/feeds/videos.xml?channel_id=UCYO_jab_esuFRV4b17AJtAw"/>
 <id>yt:channel:UCYO_jab_esuFRV4b17AJtAw</id>
 <title>3Blue1Brown</title>
 <entry>
  <id>yt:video:abc123</id>
  <yt:videoId>abc123</yt:videoId>
  <title>But what is a limit?</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=abc123"/>
  <author><name>3Blue1Brown</name><uri>https://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw</uri></author>
  <published>2026-03-04T15:00:11+00:00</published>
  <media:group>
   <media:title>But what is a limit?</media:title>
   <media:description>The epsilon-delta definition, and why &amp; how it says what it says.</media:description>
  </media:group>
 </entry>
 <entry>
  <id>yt:video:def456</id>
  <title>Compactness, visually</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=def456"/>
  <published>2026-02-01T12:00:00+00:00</published>
 </entry>
</feed>`;

/** haber.deu.edu.tr/feed/ — one item, with the image markup WordPress puts in every description. */
const DEU_NEWS = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
 <title>Dokuz Eylül Üniversitesi</title>
 <link>https://haber.deu.edu.tr</link>
 <item>
  <title>DEÜ&#8217;DE KARİYER GÜNLERİ BAŞLIYOR</title>
  <link>https://haber.deu.edu.tr/deude-kariyer-gunleri-basliyor/</link>
  <pubDate>Wed, 02 Sep 2026 09:38:06 +0000</pubDate>
  <dc:creator><![CDATA[editor]]></dc:creator>
  <guid isPermaLink="false">https://haber.deu.edu.tr/?p=20656</guid>
  <description><![CDATA[<div style="margin-bottom:20px;"><img width="2560" src="https://haber.deu.edu.tr/x.jpg" /></div>Tür&#252;n kariyer g&#252;nleri 14 Ekim&#8217;de ba&#351;l&#305;yor.]]></description>
 </item>
</channel></rss>`;

describe('reading a feed', () => {
  it('reads an Atom entry, taking the alternate link rather than the self link', () => {
    const items = parseFeed(YOUTUBE);
    expect(items).toHaveLength(2);

    const first = items[0];
    expect(first?.title).toBe('But what is a limit?');
    expect(first?.link).toBe('https://www.youtube.com/watch?v=abc123');
    expect(first?.id).toBe('yt:video:abc123');
    expect(first?.published).toBe('2026-03-04T15:00:11+00:00');
  });

  it('finds the description YouTube hides two elements deep', () => {
    const [first] = parseFeed(YOUTUBE);
    expect(first?.summary).toContain('epsilon-delta');
    // And `&amp;` came back as one ampersand, not as `&amp;` and not as nothing.
    expect(first?.summary).toContain('why & how');
  });

  it('reads an RSS item and strips the markup out of its description', () => {
    const [item] = parseFeed(DEU_NEWS);
    expect(item?.title).toBe('DEÜ’DE KARİYER GÜNLERİ BAŞLIYOR');
    expect(item?.link).toBe('https://haber.deu.edu.tr/deude-kariyer-gunleri-basliyor/');
    expect(item?.author).toBe('editor');

    // The whole `<div><img …></div>` is gone, and the Turkish characters that arrived as numeric
    // references are letters again.
    expect(item?.summary).not.toContain('<');
    expect(item?.summary).not.toContain('haber.deu.edu.tr/x.jpg');
    expect(item?.summary).toContain('Türün kariyer günleri');
  });

  it('does not expand an entity, whatever the document declares', () => {
    /*
     * The XXE case, written the way it actually appears. A parser that honours the internal subset
     * reads the file and puts it in the title; this one puts the literal text there, because it
     * has no entity table at all beyond the five XML defines.
     */
    const attack = `<?xml version="1.0"?>
<!DOCTYPE rss [ <!ENTITY secret SYSTEM "file:///C:/Data/app.db"> ]>
<rss><channel><item>
  <title>&secret;</title>
  <link>https://example.org/a</link>
</item></channel></rss>`;

    const [item] = parseFeed(attack);
    expect(item?.title).toBe('&secret;');
    expect(item?.title).not.toContain('SQLite');
  });

  it('does not let a description smuggle markup through as text', () => {
    const nasty = `<rss><channel><item>
      <title>ok</title>
      <link>https://example.org/a</link>
      <description>&lt;img src=x onerror=alert(1)&gt;</description>
    </item></channel></rss>`;

    const [item] = parseFeed(nasty);
    // The publisher wrote an escaped tag, so an escaped tag is what the text says. It is stored and
    // rendered as those characters; nothing downstream is asked to decide whether to trust it.
    expect(item?.summary).toBe('<img src=x onerror=alert(1)>');
  });

  it('survives a document that is not a feed at all', () => {
    expect(parseFeed('')).toEqual([]);
    expect(parseFeed('<html><body>404 Not Found</body></html>')).toEqual([]);
    expect(parseFeed('<rss><channel><item>')).toEqual([]);
  });

  it('stops rather than reading a file that claims to have a hundred thousand items', () => {
    const huge = `<rss><channel>${'<item><title>x</title><link>https://e.org/1</link></item>'.repeat(5000)}</channel></rss>`;
    expect(parseFeed(huge).length).toBeLessThanOrEqual(200);
  });
});
