// TextKit 1. Its layout manager asks a delegate for each glyph, so marks can have no glyph at all while the
// text keeps them. It also draws the code background, the quote bar and the checkboxes.
#import "quicknote.h"
#import <CoreText/CoreText.h>

NSString *const QNFlags = @"QNFlags", *const QNLine = @"QNLine";

@implementation QNLayout

- (uint64_t)flagsAt:(NSUInteger)i { return [[self.textStorage attribute:QNFlags atIndex:i effectiveRange:NULL] unsignedLongLongValue]; }
- (uint64_t)lineAt:(NSUInteger)i { return [[self.textStorage attribute:QNLine atIndex:i effectiveRange:NULL] unsignedLongLongValue]; }

static bool heading(uint64_t line) { return (line & 255) >= 1 && (line & 255) <= 6; }

- (NSUInteger)layoutManager:(NSLayoutManager *)manager shouldGenerateGlyphs:(const CGGlyph *)glyphs properties:(const NSGlyphProperty *)props
    characterIndexes:(const NSUInteger *)chars font:(NSFont *)font forGlyphRange:(NSRange)range {
    NSTextStorage *storage = self.textStorage;
    NSRange run = {0, 0};
    uint64_t flags = 0;
    CGGlyph *new_glyphs = NULL;
    NSGlyphProperty *new_props = NULL;
    for (NSUInteger i = 0; i < range.length; i++) {
        NSUInteger c = chars[i];
        if (!NSLocationInRange(c, run)) flags = [[storage attribute:QNFlags atIndex:c effectiveRange:&run] unsignedLongLongValue];
        if (!(flags & (QN_MARK | QN_LEAD | QN_GAP | QN_BULLET | QN_BOX))) continue;
        bool shown = NSLocationInRange(c, _active) || NSLocationInRange(c, _peek) || NSLocationInRange(c, _peek_end);
        if (shown && flags & (QN_MARK | QN_BULLET | QN_BOX)) continue;
        if (!new_props) {
            new_props = malloc(range.length * sizeof *new_props);
            new_glyphs = malloc(range.length * sizeof *new_glyphs);
            memcpy(new_props, props, range.length * sizeof *new_props);
            memcpy(new_glyphs, glyphs, range.length * sizeof *new_glyphs);
        }
        if (flags & QN_BULLET) {
            unichar dot = 0x2022;
            CGGlyph glyph;
            if (CTFontGetGlyphsForCharacters((__bridge CTFontRef)font, &dot, &glyph, 1)) new_glyphs[i] = glyph;
        } else if (flags & (QN_LEAD | QN_GAP | QN_BOX) || [self startsParagraph:c] || [self isTick:c]) {
            // These get a width from the delegate method below.
            new_props[i] = NSGlyphPropertyControlCharacter;
        } else {
            new_props[i] = NSGlyphPropertyNull;
        }
    }
    if (!new_props) return 0;
    [self setGlyphs:new_glyphs properties:new_props characterIndexes:chars font:font forGlyphRange:range];
    free(new_glyphs);
    free(new_props);
    return range.length;
}

// The mark of inline code. Its place becomes the padding of the code background.
- (bool)isTick:(NSUInteger)c { return [self.textStorage.string characterAtIndex:c] == '`' && !qn_code([self lineAt:c]); }
// A line that starts with a glyph of NSGlyphPropertyNull gets the indent of the lines after it. A control glyph does not have that fault.
- (bool)startsParagraph:(NSUInteger)c { return c == 0 || [self.textStorage.string characterAtIndex:c - 1] == '\n'; }

- (NSControlCharacterAction)layoutManager:(NSLayoutManager *)manager shouldUseAction:(NSControlCharacterAction)action forControlCharacterAtIndex:(NSUInteger)c {
    return [self flagsAt:c] ? NSControlCharacterActionWhitespace : action;
}

- (NSRect)layoutManager:(NSLayoutManager *)manager boundingBoxForControlGlyphAtIndex:(NSUInteger)glyph forTextContainer:(NSTextContainer *)container
    proposedLineFragment:(NSRect)line glyphPosition:(NSPoint)at characterIndex:(NSUInteger)c {
    uint64_t flags = [self flagsAt:c], kind = [self lineAt:c], level = kind >> 8;
    CGFloat width = 0;
    if (flags & QN_BOX) width = qn_space.box;
    else if (flags & QN_LEAD) {
        NSRange lead;
        [self.textStorage attribute:QNFlags atIndex:c effectiveRange:&lead];
        width = level * qn_space.indent / lead.length;
    } else if (flags & QN_GAP) {
        // Fills up to the text column, so that the text stays where it is when the marks appear.
        kind &= 255;
        CGFloat column = kind == QN_QUOTE ? qn_space.quote_indent : kind == QN_LIST ? qn_space.bullet_column : qn_space.task_column;
        width = MAX(2, qn_space.margin + level * qn_space.indent + column - at.x);
    } else if ([self startsParagraph:c] && heading(kind)) width = qn_heading_mark(kind);
    else if ([self isTick:c]) width = qn_space.tick;
    return NSMakeRect(at.x, at.y, width, line.size.height);
}

// Every line of a kind has the same height and baseline, with or without Bangla.
- (BOOL)layoutManager:(NSLayoutManager *)manager shouldSetLineFragmentRect:(NSRect *)rect lineFragmentUsedRect:(NSRect *)used
    baselineOffset:(CGFloat *)offset inTextContainer:(NSTextContainer *)container forGlyphRange:(NSRange)range {
    CGFloat baseline, height = qn_line_height([self lineAt:[self characterIndexForGlyphAtIndex:range.location]], &baseline);
    // Taller only for a font that would not fit, such as emoji.
    CGFloat natural = used->size.height;
    if (natural > height) { baseline += natural - height; height = natural; }
    CGFloat before = NSMinY(*used) - NSMinY(*rect), after = NSMaxY(*rect) - NSMaxY(*used);
    used->size.height = height;
    rect->size.height = before + height + after;
    *offset = before + baseline;
    return YES;
}

- (void)setExtraLineFragmentRect:(NSRect)rect usedRect:(NSRect)used textContainer:(NSTextContainer *)container {
    CGFloat baseline, height = qn_line_height(QN_BODY, &baseline);
    rect.size.height = used.size.height = height;
    [super setExtraLineFragmentRect:rect usedRect:used textContainer:container];
}

- (NSRect)rectOfBox:(NSUInteger)c {
    NSUInteger glyph = [self glyphIndexForCharacterAtIndex:c];
    NSRect line = [self lineFragmentRectForGlyphAtIndex:glyph effectiveRange:NULL];
    NSPoint at = [self locationForGlyphAtIndex:glyph];
    CGFloat size = qn_space.box;
    // Centred on the capital letters: 5.4 pt above the baseline.
    return NSMakeRect(NSMinX(line) + at.x, round(NSMinY(line) + at.y - 5.4 - size / 2), size, size);
}

- (void)eachBoxIn:(NSRange)range do:(void (^)(NSUInteger c, bool done, BOOL *stop))block {
    [self.textStorage enumerateAttribute:QNFlags inRange:range options:0 usingBlock:^(NSNumber *flags, NSRange r, BOOL *stop) {
        if (flags.unsignedLongLongValue & QN_BOX && !NSLocationInRange(r.location, self->_active))
            block(r.location, ([self lineAt:r.location] & 255) == QN_TASK_DONE, stop);
    }];
}

- (NSUInteger)boxAt:(NSPoint)point {
    if (!self.numberOfGlyphs) return NSNotFound;
    NSUInteger near = [self characterIndexForGlyphAtIndex:[self glyphIndexForPoint:point inTextContainer:self.textContainers[0]]];
    __block NSUInteger found = NSNotFound;
    [self eachBoxIn:[self.textStorage.string paragraphRangeForRange:NSMakeRange(near, 0)] do:^(NSUInteger c, bool done, BOOL *stop) {
        if (NSPointInRect(point, NSInsetRect([self rectOfBox:c], -4, -4))) found = c;
    }];
    return found;
}

// From the first to the last of the neighbouring paragraphs for which `same` holds.
- (NSRange)block:(NSRange)range same:(bool (^)(uint64_t line))same {
    NSString *text = self.textStorage.string;
    while (range.location > 0 && same([self lineAt:range.location - 1]) && ([self lineAt:range.location] & 255) != QN_FENCE_OPEN)
        range = NSUnionRange(range, [text paragraphRangeForRange:NSMakeRange(range.location - 1, 0)]);
    while (NSMaxRange(range) < text.length && same([self lineAt:NSMaxRange(range)]) && ([self lineAt:NSMaxRange(range) - 1] & 255) != QN_FENCE_CLOSE)
        range = NSUnionRange(range, [text paragraphRangeForRange:NSMakeRange(NSMaxRange(range), 0)]);
    return range;
}

- (NSRect)rectOfParagraphs:(NSRange)range {
    NSRange glyphs = [self glyphRangeForCharacterRange:range actualCharacterRange:NULL];
    NSRect first = [self lineFragmentRectForGlyphAtIndex:glyphs.location effectiveRange:NULL];
    return NSUnionRect(first, [self lineFragmentRectForGlyphAtIndex:NSMaxRange(glyphs) - 1 effectiveRange:NULL]);
}

- (void)drawBackgroundForGlyphRange:(NSRange)glyphs atPoint:(NSPoint)origin {
    NSTextStorage *storage = self.textStorage;
    NSRange range = [self characterRangeForGlyphRange:glyphs actualGlyphRange:NULL];
    NSUInteger at = range.location;
    while (at < NSMaxRange(range) && at < storage.length) {
        NSRange para = [storage.string paragraphRangeForRange:NSMakeRange(at, 0)];
        uint64_t line = [self lineAt:at];
        if (qn_code(line)) {
            para = [self block:para same:^bool(uint64_t l) { return qn_code(l); }];
            NSRect r = NSOffsetRect(NSInsetRect([self rectOfParagraphs:para], qn_space.margin, 0), origin.x, origin.y);
            [qn_color(QNCodeBack) set];
            [[NSBezierPath bezierPathWithRoundedRect:r xRadius:7 yRadius:7] fill];
        } else if ((line & 255) == QN_QUOTE) {
            para = [self block:para same:^bool(uint64_t l) { return (l & 255) == QN_QUOTE; }];
            NSRect r = [self rectOfParagraphs:para];
            r = NSMakeRect(origin.x + qn_space.margin, origin.y + NSMinY(r) + 2, qn_space.quote_bar, NSHeight(r) - 4);
            [[qn_color(QNDim) colorWithAlphaComponent:0.55] set];
            [[NSBezierPath bezierPathWithRoundedRect:r xRadius:1.5 yRadius:1.5] fill];
        } else {
            [storage enumerateAttribute:QNFlags inRange:para options:0 usingBlock:^(NSNumber *flags, NSRange r, BOOL *stop) {
                if (!(flags.unsignedLongLongValue & QN_CODE)) return;
                NSRange g = [self glyphRangeForCharacterRange:r actualCharacterRange:NULL];
                [qn_color(QNCodeBack) set];
                [self enumerateLineFragmentsForGlyphRange:g usingBlock:^(NSRect rect, NSRect used, NSTextContainer *box, NSRange line_glyphs, BOOL *stop) {
                    NSRange in_line = NSIntersectionRange(g, line_glyphs);
                    // Without the space at which the line wraps.
                    while (in_line.length > 1 && NSMaxRange(in_line) == NSMaxRange(line_glyphs)
                        && [storage.string characterAtIndex:[self characterIndexForGlyphAtIndex:NSMaxRange(in_line) - 1]] == ' ') in_line.length--;
                    // From glyph places and not from boundingRectForGlyphRange:, which is too wide for Bangla.
                    NSUInteger next = NSMaxRange(in_line);
                    CGFloat left = NSMinX(rect) + [self locationForGlyphAtIndex:in_line.location].x;
                    CGFloat right = next < NSMaxRange(line_glyphs) ? NSMinX(rect) + [self locationForGlyphAtIndex:next].x : NSMaxX(used);
                    // Around the code font, which is lower than the line. It is centred 4.6 pt above the baseline.
                    CGFloat middle = NSMinY(rect) + [self locationForGlyphAtIndex:in_line.location].y - 4.6, h = 19;
                    NSRect pill = NSMakeRect(origin.x + left - qn_space.tick, origin.y + middle - h / 2, right - left + 2 * qn_space.tick, h);
                    [[NSBezierPath bezierPathWithRoundedRect:pill xRadius:4 yRadius:4] fill];
                }];
            }];
        }
        at = MAX(NSMaxRange(para), at + 1);
    }
    [super drawBackgroundForGlyphRange:glyphs atPoint:origin];
}

- (void)drawGlyphsForGlyphRange:(NSRange)glyphs atPoint:(NSPoint)origin {
    [super drawGlyphsForGlyphRange:glyphs atPoint:origin];
    NSRange range = [self characterRangeForGlyphRange:glyphs actualGlyphRange:NULL];
    [self eachBoxIn:range do:^(NSUInteger c, bool done, BOOL *stop) {
        NSRect r = NSOffsetRect([self rectOfBox:c], origin.x, origin.y);
        if (!done) {
            NSBezierPath *box = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(r, 0.75, 0.75) xRadius:4 yRadius:4];
            box.lineWidth = 1.5;
            [qn_color(QNDim) set];
            [box stroke];
            return;
        }
        [qn_color(QNAccent) set];
        [[NSBezierPath bezierPathWithRoundedRect:r xRadius:4.5 yRadius:4.5] fill];
        NSBezierPath *tick = [NSBezierPath new];
        // The text view is flipped.
        [tick moveToPoint:NSMakePoint(NSMinX(r) + 3.8, NSMinY(r) + 7.8)];
        [tick lineToPoint:NSMakePoint(NSMinX(r) + 6.4, NSMinY(r) + 10.4)];
        [tick lineToPoint:NSMakePoint(NSMinX(r) + 11.2, NSMinY(r) + 4.9)];
        tick.lineWidth = 1.8;
        tick.lineCapStyle = NSLineCapStyleRound;
        tick.lineJoinStyle = NSLineJoinStyleRound;
        [qn_color(QNBack) set];
        [tick stroke];
    }];
}

@end
