"""Tests for resources/grok/grok_usage_reader.py using synthetic cards with invented numbers.

Run: /usr/bin/python3 -B scripts/test_grok_usage_reader.py -v   (needs Pillow and Tesseract)
"""
import io
import json
import os
import subprocess
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'resources' / 'grok'))
import grok_usage_reader as read_image  # noqa: E402

NOW = {'value': None}


def _read(data):
    return read_image.read_image(data, NOW['value'] or datetime.now().astimezone())


read_image.read = _read

LATIN = '/System/Library/Fonts/Helvetica.ttc'
KANJI = '/System/Library/Fonts/ヒラギノ角ゴシック W4.ttc'


class Mixed:
    """Helvetica for ASCII, Hiragino for Japanese, like a web card."""
    def __init__(self, size):
        self.latin, self.kanji = ImageFont.truetype(LATIN, size), ImageFont.truetype(KANJI, size)

    def runs(self, text):
        out = []
        for ch in text:
            kind = ord(ch) < 128
            if out and out[-1][0] == kind:
                out[-1][1] += ch
            else:
                out.append([kind, ch])
        return [(self.latin if k else self.kanji, t) for k, t in out]


def draw_text(d, xy, text, font, fill):
    x, y = xy
    for f, run in font.runs(text):
        d.text((x, y), run, font=f, fill=fill)
        x += d.textlength(run, font=f)


def text_width(d, text, font):
    return sum(d.textlength(run, font=f) for f, run in font.runs(text))



def ja_card(total='41%', label='使用済', reset=None, rows=('Grokビルド 17%', 'Cursor 9%', 'Grok Bot 6%'),
            total_prefix='', dark=True, k=2):
    """A Retina-sized card (k=2) shaped like the official one: total and the
    use-label top left, the reset top right, per-product rows underneath."""
    bg, fg = ((24, 26, 32), (238, 240, 244)) if dark else ((250, 250, 250), (20, 20, 24))
    img = Image.new('RGB', (1320 * k, 210 * k), bg)
    d = ImageDraw.Draw(img)
    big, small, mid = Mixed(46 * k), Mixed(40 * k), Mixed(34 * k)
    if total is not None:
        draw_text(d, (40 * k, 30 * k), total_prefix + total, big, fg)
        draw_text(d, (40 * k + text_width(d, total_prefix + total, big) + 14 * k, 36 * k), label, small, fg)
    if reset is not None:
        draw_text(d, (1280 * k - text_width(d, reset, mid), 48 * k), reset, mid, fg)
    d.rounded_rectangle((40 * k, 120 * k, 1280 * k, 132 * k), 6 * k, fill=(70, 74, 84))
    x = 40 * k
    for row in rows:
        draw_text(d, (x, 150 * k), row, mid, fg)
        x += 330 * k
    out = io.BytesIO()
    img.save(out, 'PNG')
    return out.getvalue()


def en_card(heading='Weekly limit (Test)', pct='23%', reset='Resets: December 2, 06:45'):
    img = Image.new('RGB', (420, 150), (245, 245, 245))
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', 28)
    d.text((16, 12), heading, font=f, fill=(10, 10, 10))
    d.text((16, 55), pct, font=f, fill=(10, 10, 10))
    d.text((16, 98), reset, font=f, fill=(10, 10, 10))
    out = io.BytesIO()
    img.save(out, 'PNG')
    return out.getvalue()


def stamp(when):
    return f'{when.year}年{when.month}月{when.day}日 {when.hour}:{when.minute:02d} にリセット'


def scripted(*lines, conf=92):
    """Word tuples as ocr_words returns them: (left, cy, height, text, conf, width, top)."""
    words = []
    for index, line in enumerate(lines):
        cy = 60 + index * 110
        for position, item in enumerate(line):
            text, c = item if isinstance(item, tuple) else (item, conf)
            words.append((40 + position * 90, cy, 40, text, c, 80, cy - 20, ('1', '1', str(index))))
    return words


def card(total=('41%', '使用済'), reset=('2026年12月1日', '14:25', 'にリセット'),
         products=(('Grokビルド', '17%', 'Cursor', '9%', 'Grok', 'Bot', '6%'),)):
    top = [*total, *reset] if total or reset else []
    return [line for line in (top, *products) if line]


class Scripted(unittest.TestCase):
    """The decision logic, fed with fixed OCR words so it cannot be flaky."""

    def setUp(self):
        self.now = datetime(2026, 11, 29, 15, 0).astimezone()
        NOW['value'] = self.now
        self.real = read_image.ocr_words
        self.reads = None
        self.dummy = io.BytesIO()
        Image.new('RGB', (1320, 210), (20, 20, 20)).save(self.dummy, 'PNG')

    def tearDown(self):
        read_image.ocr_words = self.real
        NOW['value'] = None

    def feed(self, *variants):
        """One scripted result per OCR call; the last repeats."""
        calls = iter(variants)
        last = []

        def fake(png, mode, langs):
            nonlocal last
            last = next(calls, last)
            return last
        read_image.ocr_words = fake

    def read(self, *variants):
        # Each variant is a list of OCR lines; pre-built word lists (8-tuples) pass through.
        self.feed(*[v if isinstance(v, list) and v and isinstance(v[0], tuple) and len(v[0]) == 8 else scripted(*v) for v in variants])
        return read_image.read(self.dummy.getvalue())

    def rejected(self, *variants):
        with self.assertRaises(ValueError):
            self.read(*variants)

    def test_total_is_the_used_label_row_not_a_product(self):
        got = self.read(card())
        self.assertEqual((got['used'], got['left']), (41.0, 59.0))
        self.assertEqual(got['reset'][:16], '2026-12-01T14:25')

    def test_total_equal_to_a_product_row_is_still_the_total(self):
        got = self.read(card(products=(('Grokビルド', '62%', 'Cursor', '41%', 'Grok', 'Bot', '3%'),)))
        self.assertEqual(got['used'], 41.0)

    def test_dropped_or_misread_colon(self):
        for time in ('1425', '14225', '14.25', '14:25'):
            self.assertEqual(self.read(card(reset=('2026年12月1日', time, 'にリセット')))['reset'][:16], '2026-12-01T14:25', time)

    def test_words_are_joined_across_spaces(self):
        got = self.read(card(total=('41', '%', '使用', '済'), reset=('2026', '年', '12', '月', '1', '日', '14:25', 'に', 'リセ', 'ット')))
        self.assertEqual(got['used'], 41.0)

    def test_breakdown_only_is_rejected(self):
        self.rejected(card(total=(), reset=()))

    def test_breakdown_and_reset_without_total_is_rejected(self):
        self.rejected(card(total=()))

    def test_total_without_use_label_is_rejected(self):
        self.rejected(card(total=('41%',)))

    def test_missing_reset_is_rejected(self):
        self.rejected(card(reset=()))

    def test_past_reset_is_rejected(self):
        self.rejected(card(reset=('2026年11月28日', '14:25', 'にリセット')))

    def test_reset_more_than_a_week_away_is_rejected(self):
        self.rejected(card(reset=('2026年12月20日', '14:25', 'にリセット')))

    def test_impossible_time_is_rejected(self):
        self.rejected(card(reset=('2026年12月1日', '25:61', 'にリセット')))

    def test_remaining_label_is_rejected(self):
        self.rejected(card(total=('41%', '残り')))
        self.rejected(card(total=('41%', '使用済', '残り')))

    def test_two_totals_are_rejected(self):
        self.rejected(card(products=(('Grokビルド', '17%', '使用済'), ('Cursor', '9%', '使用済'))))

    def test_total_label_on_a_product_row_is_rejected(self):
        self.rejected(card(total=(), products=(('Grokビルド', '17%', '使用済'), ('Cursor', '9%'))))

    def test_total_below_a_product_row_is_rejected(self):
        self.rejected(card(total=(), reset=(), products=(('Grokビルド', '17%'), ('41%', '使用済', '2026年12月1日', '14:25', 'にリセット'))))

    def test_total_and_reset_on_different_rows_are_rejected(self):
        self.rejected([('41%', '使用済'), ('2026年12月1日', '14:25', 'にリセット'), ('Grokビルド', '17%')])

    def test_low_confidence_total_is_rejected(self):
        self.rejected(card(total=(('41%', 40), '使用済')))
        self.rejected(card(total=('41%', ('使用済', 40))))

    def test_reads_that_disagree_are_rejected(self):
        good, other = scripted(*card()), scripted(*card(total=('11%', '使用済')))
        self.feed(good, good, other)
        with self.assertRaises(ValueError):
            read_image.read(self.dummy.getvalue())

    def test_one_failed_read_is_only_a_miss_but_too_many_are_rejected(self):
        good, bad = scripted(*card()), scripted(*card(reset=()))
        self.feed(good, good, bad, good, bad, good, good)
        self.assertEqual(read_image.read(self.dummy.getvalue())['used'], 41.0)
        self.feed(good, good, bad, bad, bad, bad, good)
        with self.assertRaises(ValueError):
            read_image.read(self.dummy.getvalue())

    def test_english_card_is_not_taken_as_japanese(self):
        # No 使用済 / にリセット cue: the card is read by the English rules instead.
        self.feed(scripted(['Weekly', 'limit'], ['23%'], ['Resets:', 'December', '2,', '06:45']))
        got = read_image.read(self.dummy.getvalue())
        self.assertEqual((got['used'], got['reset'][:16]), (23.0, '2026-12-02T06:45'))

    def test_english_breakdown_words_are_rejected(self):
        self.feed(scripted(['Weekly', 'limit'], ['Grok', 'Build', '23%'], ['Resets:', 'December', '2,', '06:45']))
        with self.assertRaises(ValueError):
            read_image.read(self.dummy.getvalue())


class RenderedCards(unittest.TestCase):
    """Real OCR on drawn cards. English must read; Japanese must never be wrong."""

    def setUp(self):
        self.when = (datetime.now() + timedelta(days=2)).replace(hour=14, minute=25, second=0, microsecond=0)

    def run_cli(self, png):
        proc = subprocess.run(['/usr/bin/python3', '-B', str(HERE.parent / 'resources' / 'grok' / 'grok_usage_reader.py'), '--image'],
                              input=png, capture_output=True, timeout=300, check=True)
        return json.loads(proc.stdout)

    def test_english_card_reads(self):
        got = read_image.read(en_card())
        self.assertEqual((got['used'], got['left']), (23.0, 77.0))
        self.assertEqual(set(self.run_cli(en_card())), {'at', 'left', 'reset', 'used'})

    def test_english_without_weekly_heading_is_rejected(self):
        with self.assertRaises(Exception):
            read_image.read(en_card(heading='Cursor build usage'))

    def test_english_breakdown_only_is_rejected(self):
        with self.assertRaises(Exception):
            read_image.read(en_card(heading='Breakdown: Grok Build', pct='12%'))

    def test_japanese_breakdown_only_is_rejected(self):
        with self.assertRaises(Exception):
            read_image.read(ja_card(total=None, reset=None))
        self.assertEqual(set(self.run_cli(ja_card(total=None, reset=None))), {'error'})

    def test_japanese_total_never_comes_back_wrong(self):
        # Tesseract tends to read this 7 as a 1. Rejecting is fine; a wrong number is not.
        for dark in (True, False):
            for total, want in (('73%', 73.0), ('41%', 41.0)):
                try:
                    got = read_image.read(ja_card(total=total, reset=stamp(self.when), dark=dark))
                except Exception:
                    continue
                self.assertEqual(got['used'], want)
                self.assertEqual(datetime.fromisoformat(got['reset']).replace(tzinfo=None), self.when)

    def test_not_an_image_is_rejected(self):
        with self.assertRaises(Exception):
            read_image.read(b'not an image')


if __name__ == '__main__':
    unittest.main()
