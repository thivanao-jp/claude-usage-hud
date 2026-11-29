"""Read one Grok weekly-usage observation that the user pasted into the HUD settings.

Usage:  python3 -B grok_usage_reader.py --text   < copied official text
        python3 -B grok_usage_reader.py --image  < PNG / JPEG bytes

Prints one JSON object: {"used", "left", "reset", "at"} or {"error": "<code>"}.

Only the official usage display is accepted (Grok Build `/usage`, grok.com
Settings -> Usage). The total weekly percentage and the reset date/time must
both be unambiguous; a per-product breakdown alone is never used as the total.
Images are read with the local Tesseract OCR. Nothing is stored, logged or sent
anywhere by this script: the input arrives on stdin and the result leaves on
stdout.
"""
import csv
import io
import json
import re
import shutil
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path

MAX_TEXT = 25000
MAX_BYTES = 8 * 1024 * 1024
TESSDATA = str(Path(__file__).resolve().parent / 'tessdata')
TESSERACT_CANDIDATES = ('/opt/homebrew/bin/tesseract', '/usr/local/bin/tesseract')


class Rejected(ValueError):
    def __init__(self, code='unreadable'):
        super().__init__(code)
        self.code = code


# ---------------------------------------------------------------- text
PERCENT = re.compile(r'(?<![\d.])(\d{1,3}(?:\.\d+)?)(?:\s|　)*[%％]')
TOTAL_LINE = re.compile(r'weekly|usage|使用量|週次|週', re.I)
SKIP_PERCENT_LINE = re.compile(r'\bctx\b|context window|context:|コンテキスト|token', re.I)
RESET_LINE = re.compile(r'reset|リセット|更新', re.I)
USAGE_CUE = re.compile(r'usage|weekly|reset|limit|supergrok|使用|週|リセット|残|上限', re.I)
DATE_ISO = re.compile(r'(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[ T　](\d{1,2}):(\d{2})(?::(\d{2}))?)?')
DATE_EN = re.compile(
    r'(January|February|March|April|May|June|July|August|September|October|November|December)'
    r'\s+(\d{1,2}),?\s+(\d{4})(?:,?\s+(\d{1,2}):(\d{2})\s*(AM|PM)?)?', re.I)
MONTHS = {m: i + 1 for i, m in enumerate((
    'january', 'february', 'march', 'april', 'may', 'june', 'july',
    'august', 'september', 'october', 'november', 'december'))}


def _used_percent(text):
    if re.search(r'you hit your weekly limit', text, re.I) or ('週次' in text and re.search(r'上限に達', text)):
        return 100.0
    if not USAGE_CUE.search(text):
        return None
    every, totals = [], []
    for line in text.splitlines():
        if SKIP_PERCENT_LINE.search(line):
            continue
        found = [float(m.group(1)) for m in PERCENT.finditer(line) if 0 <= float(m.group(1)) <= 100]
        every.extend(found)
        if found and TOTAL_LINE.search(line) and len(found) == 1:
            totals.append(found[0])
    if len(totals) == 1:
        return totals[0]
    if len(every) == 1:
        return every[0]
    return None


def _reset_at(text, tz):
    blob = '\n'.join(line for line in text.splitlines() if RESET_LINE.search(line))
    match = DATE_ISO.search(blob)
    if match:
        y, mo, d, h, mi, s = match.groups()
        return datetime(int(y), int(mo), int(d), int(h or 0), int(mi or 0), int(s or 0), tzinfo=tz)
    match = DATE_EN.search(blob)
    if not match:
        return None
    hour = int(match.group(4) or 0)
    ampm = (match.group(6) or '').upper()
    if ampm == 'PM' and hour < 12:
        hour += 12
    if ampm == 'AM' and hour == 12:
        hour = 0
    return datetime(int(match.group(3)), MONTHS[match.group(1).lower()], int(match.group(2)),
                    hour, int(match.group(5) or 0), tzinfo=tz)


def parse_text(text, now):
    text = re.sub(r'\x1b\[[0-9;?]*[ -/]*[@-~]', '', text)
    if len(text) > MAX_TEXT or not re.search(r'(weekly|週次|週間|週ごと)', text, re.I):
        raise Rejected('no-weekly')
    if re.search(r'(remaining|\bleft\b|残り|残量).{0,18}\d+\s*[%％]|\d+\s*[%％].{0,10}(remaining|left|残り)', text, re.I):
        raise Rejected('ambiguous')
    if len(re.findall(r'(?<![\d.-])(?:100(?:\.0+)?|[1-9]?\d(?:\.\d+)?)\s*[%％]', text)) != 1:
        raise Rejected('ambiguous')
    # "Resets: December 2, 06:45" has no year: accept it only if exactly one
    # candidate year puts it within the coming week.
    month = re.search(r'(?:resets?\s*[:：]?\s*)([A-Za-z]+)\s+(\d{1,2}),\s*(\d{1,2}):(\d{2})(?!\d)(?:\s*(AM|PM))?', text, re.I)
    if month:
        label, day, hour, minute, ampm = month.groups()
        matches = []
        for year in (now.year, now.year + 1):
            fmt = '%B %d %Y %I:%M %p' if ampm else '%B %d %Y %H:%M'
            try:
                dt = datetime.strptime(f'{label} {day} {year} {hour}:{minute}' + (f' {ampm}' if ampm else ''), fmt)
            except ValueError:
                continue
            dt = dt.replace(tzinfo=now.tzinfo)
            if now < dt <= now + timedelta(days=7, minutes=1):
                matches.append(dt)
        if len(matches) != 1:
            raise Rejected('reset')
        text = text[:month.start()] + 'Resets: ' + matches[0].strftime('%Y-%m-%d %H:%M') + text[month.end():]
    used = _used_percent(text)
    try:
        reset = _reset_at(text, now.tzinfo)
    except ValueError:
        reset = None
    if used is None:
        raise Rejected('ambiguous')
    if reset is None or reset <= now:
        raise Rejected('reset')
    return {
        'used': used,
        'left': round(100 - used, 4),
        'reset': reset.isoformat(timespec='seconds'),
        'at': now.isoformat(timespec='seconds'),
    }


# ---------------------------------------------------------------- image
JA_TOTAL = re.compile(r'(?<![\d.])(100(?:\.0+)?|[1-9]?\d(?:\.\d+)?)[%％]使用済')
# The colon of the time is often dropped or read as a digit (18:37 -> 1837, 18137).
JA_RESET = re.compile(r'(\d{4})年(\d{1,2})月(\d{1,2})日(\d{1,2})(?:[:：.]|\d)?(\d{2})にリセット')
JA_PRODUCT = re.compile(r'grok|cursor|bot|ビルド|ボット|x\s*premium', re.I)
JA_CUE = re.compile(r'使用済|リセット')
JA_REMAIN = re.compile(r'残り|残量|remaining|left', re.I)
MIN_CONF = 65
# Tesseract reads digits best when they are about this tall (pixels). Larger
# renderings of the same card can turn a 7 into a 1 with high confidence.
DIGIT_HEIGHT = 24


def tesseract():
    for path in TESSERACT_CANDIDATES:
        if Path(path).is_file():
            return path
    found = shutil.which('tesseract')
    if not found:
        raise Rejected('no-ocr')
    return found


def ocr_words(png, mode, langs):
    cmd = [tesseract(), 'stdin', 'stdout', '--tessdata-dir', TESSDATA, '-l', langs, '--psm', mode, 'tsv']
    proc = subprocess.run(cmd, input=png, capture_output=True, timeout=40, check=True)
    words = []
    for row in csv.DictReader(io.StringIO(proc.stdout.decode()), delimiter='\t', quoting=csv.QUOTE_NONE):
        if row['level'] == '5' and row['text'].strip():
            top, height = int(row['top']), int(row['height'])
            words.append((int(row['left']), top + height / 2, height, row['text'].strip(), float(row['conf']),
                          int(row['width']), top, (row['block_num'], row['par_num'], row['line_num'])))
    return words


def group_lines(words):
    """Group words by vertical centre. Returns [(cy, normalised text, words)]."""
    lines = []
    for word in sorted(words, key=lambda w: w[1]):
        cy, height = word[1], word[2]
        if lines and abs(cy - lines[-1]['cy']) < 0.4 * max(height, lines[-1]['h']):
            line = lines[-1]
            line['words'].append(word)
            line['cy'] = sum(w[1] for w in line['words']) / len(line['words'])
            line['h'] = max(line['h'], height)
        else:
            lines.append({'cy': cy, 'h': height, 'words': [word]})
    out = []
    for line in lines:
        ordered = sorted(line['words'])
        text = re.sub(r'\s+', '', ''.join(w[3] for w in ordered)).replace('％', '%')
        out.append((line['cy'], text, ordered))
    return out


def read_japanese_once(lines, now):
    totals = [(cy, m, words) for cy, text, words in lines for m in JA_TOTAL.finditer(text)]
    resets = [(cy, m, words) for cy, text, words in lines for m in JA_RESET.finditer(text)]
    if len(totals) != 1 or len(resets) != 1:
        raise Rejected()
    (total_cy, total, total_words), (reset_cy, reset, _) = totals[0], resets[0]
    total_text = next(t for cy, t, _ in lines if cy == total_cy)
    # The total must not be a product row, and must sit above every product row.
    if JA_PRODUCT.search(total_text) or JA_REMAIN.search(total_text):
        raise Rejected()
    if abs(total_cy - reset_cy) > 0.5 * max(w[2] for w in total_words):
        raise Rejected()
    if any(cy <= total_cy for cy, text, _ in lines if JA_PRODUCT.search(text)):
        raise Rejected()
    for cy, text, words in lines:
        if cy in (total_cy, reset_cy):
            for word in words:
                if re.search(r'%|％|使用|済', word[3]) and word[4] < MIN_CONF:
                    raise Rejected()
    year, month, day, hour, minute = (int(g) for g in reset.groups())
    if not (0 <= hour < 24 and 0 <= minute < 60):
        raise Rejected()
    try:
        reset_at = datetime(year, month, day, hour, minute, tzinfo=now.tzinfo)
    except ValueError:
        raise Rejected()
    if not now < reset_at <= now + timedelta(days=7, minutes=1):
        raise Rejected('reset')
    return parse_text('週次 %s%%\nResets: %04d-%02d-%02d %02d:%02d' % (total.group(1), year, month, day, hour, minute), now)


def read_english_once(png, mode, now):
    lines = {}
    for word in ocr_words(png, mode, 'eng'):
        lines.setdefault(word[7], []).append((word[3], word[4]))
    text = '\n'.join(' '.join(w for w, _ in line) for line in lines.values())
    heading = r'\bweekly\s+(?:limit|(?:[a-z]+\s+){1,2}limit)\b'
    if (len(re.findall(heading, text, re.I)) != 1 or len(re.findall(r'\bresets?\b', text, re.I)) != 1
            or re.search(r'\b(?:remaining|left|session usage|credits?|breakdown|balance|context|chat|api|build)\b', text, re.I)):
        raise Rejected()
    if not re.search(r'(?<![\w.\-])(?:100(?:\.0+)?|[1-9]?\d(?:\.\d+)?)\s*%(?!\w)', text):
        raise Rejected()
    for line in lines.values():
        if any((w.endswith('%') or re.search(r'\d', w) or w.lower().startswith(('weekly', 'limit', 'reset'))) and conf < MIN_CONF
               for w, conf in line):
            raise Rejected()
    if not re.search(r'\bresets?\s*[:：]?\s*(?:[a-z]+\s+\d{1,2},\s*\d{1,2}:\d{2}(?:\s*[AP]M)?|\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*$',
                     text, re.I | re.M):
        raise Rejected()
    if text.index('%') < re.search(heading, text, re.I).start():
        raise Rejected()
    return parse_text(text, now)


def prepare(src, factor=1.0, scale_below=None):
    """Grayscale, dark-on-light, contrast-stretched PNG scaled by `factor`."""
    from PIL import Image, ImageOps
    img = src.convert('L')
    if sum(img.resize((1, 1)).getdata()) < 128:
        img = ImageOps.invert(img)
    img = ImageOps.autocontrast(img)
    if (scale_below is None or img.width < scale_below) and factor != 1.0:
        img = img.resize((max(1, round(img.width * factor)), max(1, round(img.height * factor))), Image.LANCZOS)
    buf = io.BytesIO()
    ImageOps.expand(img, 12, fill=255).save(buf, 'PNG')
    return buf.getvalue()


def digit_scale(lines):
    heights = sorted(w[2] for _, _, words in lines for w in words if '%' in w[3])
    if not heights:
        return 1.0
    return min(3.0, max(0.2, DIGIT_HEIGHT / heights[len(heights) // 2]))


def read_image(data, now):
    try:
        from PIL import Image
    except ImportError:
        raise Rejected('no-ocr')
    if not data or len(data) > MAX_BYTES:
        raise Rejected('image')
    try:
        src = Image.open(io.BytesIO(data))
        if src.format not in ('PNG', 'JPEG') or src.width * src.height > 4_000_000:
            raise Rejected('image')
        src.load()
    except Rejected:
        raise
    except Exception:
        raise Rejected('image')
    native = prepare(src)
    lines = group_lines(ocr_words(native, '6', 'jpn+eng'))
    if not JA_CUE.search(''.join(text for _, text, _ in lines)):
        # Small captures may only become readable when enlarged.
        enlarged = prepare(src, 2)
        lines = group_lines(ocr_words(enlarged, '6', 'jpn+eng'))
        if JA_CUE.search(''.join(text for _, text, _ in lines)):
            native = enlarged
        else:
            lines = None
    if lines is not None:
        # Digits are the weak point of OCR (7 can come back as 1), so the card
        # is read at three scales around the best digit size, in two layout
        # modes. A failed read is only a miss, but two reads that disagree on a
        # value reject the whole image, and at least three of the six must succeed.
        base = digit_scale(lines)
        results = []
        for factor in (base * 0.8, base, base * 1.25):
            png = prepare(Image.open(io.BytesIO(native)), factor)
            for mode in ('6', '11'):
                try:
                    results.append(read_japanese_once(group_lines(ocr_words(png, mode, 'jpn+eng')), now))
                except Rejected as error:
                    if error.code == 'no-ocr':
                        raise
                except Exception:
                    pass
        if len(results) < 3 or any({**r, 'at': None} != {**results[0], 'at': None} for r in results):
            raise Rejected()
        return results[0]
    en_png = prepare(src, 2, 1100) if src.height < 700 else native
    first = read_english_once(en_png, '6', now)
    if read_english_once(en_png, '11', now) != first:
        raise Rejected()
    return first


def main(argv):
    now = datetime.now().astimezone()
    try:
        if argv[1:] == ['--text']:
            result = parse_text(sys.stdin.read(MAX_TEXT + 1), now)
        elif argv[1:] == ['--image']:
            result = read_image(sys.stdin.buffer.read(MAX_BYTES + 1), now)
        else:
            raise Rejected('usage')
    except Rejected as error:
        result = {'error': error.code}
    except Exception:
        result = {'error': 'unreadable'}
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
