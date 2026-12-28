// Test control, off without `--control FIFO`. Each line of the FIFO is one command. Key events go into
// this app's own queue only, which needs no Accessibility permission and cannot reach another app.
#import "quicknote.h"
#import <Carbon/Carbon.h>

static const char *KEYS = "asdfhgzxcv\0bqweryt123465=97-80]ou[ip\0lj'k;\\,/nm.\t `";
static const char *SHIFTED = "ASDFHGZXCV\0BQWERYT!@#$^%+(&_*)}OU{IP\0LJ\"K:|<?NM>\t ~";

static void key(unsigned short code, NSString *chars, NSEventModifierFlags flags) {
    for (int up = 0; up < 2; up++)
        [NSApp postEvent:[NSEvent keyEventWithType:up ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint modifierFlags:flags
            timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:qn_panel.windowNumber context:nil
            characters:chars charactersIgnoringModifiers:chars isARepeat:NO keyCode:code] atStart:NO];
}

static void type(unichar c, NSEventModifierFlags flags) {
    NSString *chars = [NSString stringWithCharacters:&c length:1];
    if (c == '\n') { key(kVK_Return, @"\r", flags); return; }
    for (unsigned short i = 0; i < 51; i++) {
        if (KEYS[i] == c) { key(i, chars, flags); return; }
        if (SHIFTED[i] == c) { key(i, chars, flags | NSEventModifierFlagShift); return; }
    }
    fprintf(stderr, "control: no key for U+%04X\n", c);
}

static void probe(void) {
    NSMutableString *fonts = [NSMutableString new];
    [qn_editor.textStorage enumerateAttribute:NSFontAttributeName inRange:NSMakeRange(0, qn_editor.string.length) options:0
        usingBlock:^(NSFont *font, NSRange r, BOOL *stop) {
            if (fonts.length < 400) [fonts appendFormat:@" %lu+%lu:%@/%.0f", r.location, r.length, font.fontName, font.pointSize];
        }];
    fprintf(stderr, "probe pid=%d panel=%d text_view=%d key=%d selected=%lu+%lu scroll=%.1f active=%lu+%lu length=%lu marked=%d restyles=%llu restyled=%lu+%lu undo=%d windows=%lu item=[%s] fonts=%s\n",
        getpid(), qn_panel != nil, qn_editor != nil, qn_panel.keyWindow, qn_editor.selectedRange.location, qn_editor.selectedRange.length,
        qn_editor.enclosingScrollView.contentView.bounds.origin.y, ((QNLayout *)qn_editor.layoutManager).active.location, ((QNLayout *)qn_editor.layoutManager).active.length, qn_editor.string.length, qn_editor.hasMarkedText,
        qn_restyles, qn_restyled.location, qn_restyled.length, qn_editor.undoManager.canUndo, NSApp.windows.count, qn_item().UTF8String, fonts.UTF8String);
}

// A point just inside the left edge of a character, from the cursor positions of its line. The rectangle of a glyph is
// no use here: TextKit 1 gives one that is too wide for Bangla.
static NSPoint point_of(NSUInteger c) {
    NSLayoutManager *layout = qn_editor.layoutManager;
    NSRect line = [layout lineFragmentRectForGlyphAtIndex:[layout glyphIndexForCharacterAtIndex:c] effectiveRange:NULL];
    NSUInteger n = [layout getLineFragmentInsertionPointsForCharacterAtIndex:c alternatePositions:NO inDisplayOrder:NO positions:NULL characterIndexes:NULL];
    CGFloat x[n + 1];
    NSUInteger at[n + 1], i = 0;
    [layout getLineFragmentInsertionPointsForCharacterAtIndex:c alternatePositions:NO inDisplayOrder:NO positions:x characterIndexes:at];
    while (i + 1 < n && at[i] < c) i++;
    // Hidden marks share one place with the character after them.
    CGFloat width = 4;
    for (NSUInteger j = i + 1; j < n; j++) if (x[j] > x[i] + 0.01) { width = x[j] - x[i]; break; }
    NSPoint o = qn_editor.textContainerOrigin;
    return [qn_editor convertPoint:NSMakePoint(x[i] + MIN(2, width * 0.3) + o.x, NSMidY(line) + o.y) toView:nil];
}
static void mouse(NSEventType kind, NSPoint p, NSEventModifierFlags flags) {
    [NSApp postEvent:[NSEvent mouseEventWithType:kind location:p modifierFlags:flags timestamp:NSProcessInfo.processInfo.systemUptime
        windowNumber:qn_panel.windowNumber context:nil eventNumber:0 clickCount:1 pressure:kind == NSEventTypeLeftMouseUp ? 0 : 1] atStart:NO];
}
// Presses at character `from`, moves to `to` and releases there, through the app's own event queue.
static void drag(NSUInteger from, NSUInteger to, NSEventModifierFlags flags) {
    if (MAX(from, to) >= qn_editor.string.length) return;
    [qn_editor scrollRangeToVisible:NSMakeRange(from, 1)];
    mouse(NSEventTypeLeftMouseDown, point_of(from), flags);
    if (to != from) mouse(NSEventTypeLeftMouseDragged, point_of(to), flags);
    mouse(NSEventTypeLeftMouseUp, point_of(to), flags);
}

// Where a click just inside the left edge of each shown character puts the cursor.
static void hits(void) {
    QNLayout *layout = (QNLayout *)qn_editor.layoutManager;
    NSString *text = qn_editor.string;
    unsigned long n = 0, wrong = 0;
    for (NSUInteger c = 0; c < text.length; c = NSMaxRange([text rangeOfComposedCharacterSequenceAtIndex:c])) {
        NSUInteger glyph = [layout glyphIndexForCharacterAtIndex:c];
        if ([layout propertyForGlyphAtIndex:glyph] & (NSGlyphPropertyNull | NSGlyphPropertyControlCharacter)) continue;
        n++;
        NSUInteger at = [qn_editor characterIndexForInsertionAtPoint:[qn_editor convertPoint:point_of(c) fromView:nil]];
        if (at == c) continue;
        wrong++;
        fprintf(stderr, "hits %lu goes to %lu \"%s\"\n", c, at, [text substringWithRange:NSMakeRange(MIN(at, c), MAX(at, c) - MIN(at, c) + 1)].UTF8String);
    }
    fprintf(stderr, "hits done n=%lu wrong=%lu\n", n, wrong);
}

// How long the app needs when the cursor goes from one line with marks to another.
static void line_moves(void) {
    NSMutableArray *all = [NSMutableArray new];
    for (int i = 0; i < 60; i++) {
        uint64_t start = qn_now();
        [qn_editor doCommandBySelector:i < 30 ? @selector(moveDown:) : @selector(moveUp:)];
        [qn_editor displayIfNeeded];
        [all addObject:@(qn_now() - start)];
    }
    extern void qn_report(NSString *, NSArray *);
    qn_report(@"moving one line", all);
}

// Runs the movement commands over the whole note here and in a plain NSTextView with the same text, and compares each step.
static void compare(void) {
    NSString *text = [qn_editor.string copy];
    NSTextView *plain = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, 100000, 1000)];
    plain.richText = NO;
    // The same fonts, because AppKit finds words differently in a fixed-pitch font. Its own layout manager hides nothing.
    [plain.textStorage setAttributedString:qn_editor.textStorage];
    const struct { SEL command; bool back; } moves[] = {
        {@selector(moveRight:), false}, {@selector(moveLeft:), true}, {@selector(moveWordRight:), false}, {@selector(moveWordLeft:), true},
        {@selector(moveRightAndModifySelection:), false}, {@selector(moveLeftAndModifySelection:), true},
        {@selector(moveWordRightAndModifySelection:), false}, {@selector(moveWordLeftAndModifySelection:), true},
        {@selector(moveToEndOfParagraph:), false}, {@selector(moveToBeginningOfParagraph:), true},
    };
    for (size_t m = 0; m < sizeof moves / sizeof *moves; m++) {
        unsigned long steps = 0, wrong = 0, extra = 0;
        NSRange start = NSMakeRange(moves[m].back ? text.length : 0, 0), last = {NSNotFound, 0};
        qn_editor.selectedRange = plain.selectedRange = start;
        while (steps < 5000) {
            NSRange before = qn_editor.selectedRange;
            [qn_editor doCommandBySelector:moves[m].command];
            [plain doCommandBySelector:moves[m].command];
            if (NSEqualRanges(plain.selectedRange, last)) break;
            last = plain.selectedRange;
            steps++;
            // Word moves may stop once more at a mark, also with hiding off. They must still reach every stop of the plain view.
            for (int i = 0; i < 4 && strstr(sel_getName(moves[m].command), "Word") && !NSEqualRanges(qn_editor.selectedRange, last); i++) {
                extra++;
                [qn_editor doCommandBySelector:moves[m].command];
            }
            if (!NSEqualRanges(qn_editor.selectedRange, last)) {
                if (!wrong++) fprintf(stderr, "compare first difference %s here=%lu+%lu plain=%lu+%lu\n", sel_getName(moves[m].command),
                    qn_editor.selectedRange.location, qn_editor.selectedRange.length, last.location, last.length);
                fprintf(stderr, "compare difference %s from %lu to %lu, plain to %lu\n", sel_getName(moves[m].command), before.location + before.length, NSMaxRange(qn_editor.selectedRange), NSMaxRange(last));
                qn_editor.selectedRange = last;
            }
        }
        fprintf(stderr, "compare %s steps=%lu extra_stops=%lu wrong=%lu\n", sel_getName(moves[m].command), steps, extra, wrong);
    }
    // Down and up depend on where lines wrap. They must reach every paragraph and never stick.
    for (int up = 0; up < 2; up++) {
        NSMutableIndexSet *seen = [NSMutableIndexSet new];
        NSUInteger at = up ? text.length : 0;
        unsigned long steps = 0, paragraphs = 0;
        qn_editor.selectedRange = NSMakeRange(at, 0);
        for (;; steps++) {
            [seen addIndex:[text paragraphRangeForRange:NSMakeRange(at, 0)].location];
            [qn_editor doCommandBySelector:up ? @selector(moveUp:) : @selector(moveDown:)];
            NSUInteger now = qn_editor.selectedRange.location;
            if (up ? now >= at : now <= at) break;
            at = now;
        }
        for (NSUInteger p = 0; p < text.length; p = NSMaxRange([text paragraphRangeForRange:NSMakeRange(p, 0)])) paragraphs++;
        [seen removeIndex:text.length];
        fprintf(stderr, "compare %s steps=%lu paragraphs=%lu of %lu\n", up ? "moveUp:" : "moveDown:", steps, seen.count, paragraphs);
    }
    fprintf(stderr, "compare done same_text=%d\n", [text isEqual:qn_editor.string]);
}

void qn_report(NSString *name, NSArray<NSNumber *> *all) {
    if (!all.count) return;
    NSArray<NSNumber *> *s = [all sortedArrayUsingSelector:@selector(compare:)];
    double median = (s[(s.count - 1) / 2].doubleValue + s[s.count / 2].doubleValue) / 2;
    fprintf(stderr, "timing %s n=%lu median_us=%.0f max_us=%.0f\n", name.UTF8String, s.count, median / 1e3, s.lastObject.doubleValue / 1e3);
}

// Puts the cursor in every paragraph and reports what its marks move: its height, the scroll position, and the text of its first line.
static void jumps(void) {
    QNLayout *layout = (QNLayout *)qn_editor.layoutManager;
    NSString *text = qn_editor.string;
    NSClipView *clip = qn_editor.enclosingScrollView.contentView;
    unsigned long n = 0, tall = 0, scrolled = 0, y_moved = 0;
    for (NSUInteger at = 0; at < text.length; n++) {
        NSRange para = [text paragraphRangeForRange:NSMakeRange(at, 0)];
        NSRect (^box)(void) = ^NSRect { return [layout boundingRectForGlyphRange:[layout glyphRangeForCharacterRange:para actualCharacterRange:NULL] inTextContainer:qn_editor.textContainer]; };
        // Away first, to a paragraph that is not next to it.
        qn_editor.selectedRange = NSMakeRange(at > text.length / 2 ? 0 : text.length, 0);
        [qn_editor scrollRangeToVisible:para];
        CGFloat y = clip.bounds.origin.y;
        NSRect before = box();
        qn_editor.selectedRange = NSMakeRange(at, 0);
        NSRect after = box();
        if (fabs(NSHeight(after) - NSHeight(before)) > 0.5) { tall++; fprintf(stderr, "jump height %+.0f \"%s\"\n", NSHeight(after) - NSHeight(before), [text substringWithRange:NSMakeRange(at, MIN(para.length, 40))].UTF8String); }
        if (fabs(NSMinY(after) - NSMinY(before)) > 0.5) y_moved++;
        if (fabs(clip.bounds.origin.y - y) > 0.5) { scrolled++; fprintf(stderr, "jump scroll %+.1f at %lu\n", clip.bounds.origin.y - y, at); }
        at = NSMaxRange(para);
    }
    fprintf(stderr, "jumps paragraphs=%lu height=%lu top_moved=%lu scrolled=%lu\n", n, tall, y_moved, scrolled);
}

static void run(NSString *line) {
    NSRange space = [line rangeOfString:@" "];
    NSString *name = space.length ? [line substringToIndex:space.location] : line;
    NSString *rest = space.length ? [line substringFromIndex:NSMaxRange(space)] : @"";
    rest = [rest stringByReplacingOccurrencesOfString:@"\\n" withString:@"\n"];
    if ([name isEqual:@"hotkey"]) {
        // The same Carbon event that the window server's key press becomes, sent to the same handler.
        EventRef event;
        CreateEvent(NULL, kEventClassKeyboard, kEventHotKeyPressed, GetCurrentEventTime(), kEventAttributeNone, &event);
        SendEventToEventTarget(event, GetApplicationEventTarget());
        ReleaseEvent(event);
    } else if ([name isEqual:@"type"]) {
        for (NSUInteger i = 0; i < rest.length; i++) type([rest characterAtIndex:i], 0);
    } else if ([name isEqual:@"cmd"] && rest.length) {
        type([rest characterAtIndex:0], NSEventModifierFlagCommand);
    } else if ([name isEqual:@"esc"]) {
        key(kVK_Escape, @"\x1b", 0);
    } else if ([name isEqual:@"end"]) {
        unichar down = NSDownArrowFunctionKey;
        key(kVK_DownArrow, [NSString stringWithCharacters:&down length:1], NSEventModifierFlagCommand | NSEventModifierFlagFunction | NSEventModifierFlagNumericPad);
    } else if ([name isEqual:@"mark"]) {
        [qn_editor setMarkedText:rest selectedRange:NSMakeRange(rest.length, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
    } else if ([name isEqual:@"commit"]) {
        [qn_editor insertText:rest replacementRange:NSMakeRange(NSNotFound, 0)];
    } else if ([name isEqual:@"select"]) {
        if ((NSUInteger)rest.integerValue <= qn_editor.string.length) qn_editor.selectedRange = NSMakeRange((NSUInteger)rest.integerValue, 0);
    } else if ([name isEqual:@"probe"]) {
        probe();
    } else if ([name isEqual:@"click"]) {
        drag((NSUInteger)rest.integerValue, (NSUInteger)rest.integerValue, 0);
    } else if ([name isEqual:@"drag"]) {
        NSArray<NSString *> *ends = [rest componentsSeparatedByString:@" "];
        drag((NSUInteger)ends[0].integerValue, (NSUInteger)ends[1].integerValue, 0);
    } else if ([name isEqual:@"arrow"]) {
        // For example `arrow shift option right`.
        NSEventModifierFlags flags = NSEventModifierFlagFunction | NSEventModifierFlagNumericPad;
        if ([rest containsString:@"shift"]) flags |= NSEventModifierFlagShift;
        if ([rest containsString:@"option"]) flags |= NSEventModifierFlagOption;
        bool left = [rest hasSuffix:@"left"], right = [rest hasSuffix:@"right"], up = [rest hasSuffix:@"up"];
        unichar c = left ? NSLeftArrowFunctionKey : right ? NSRightArrowFunctionKey : up ? NSUpArrowFunctionKey : NSDownArrowFunctionKey;
        key(left ? kVK_LeftArrow : right ? kVK_RightArrow : up ? kVK_UpArrow : kVK_DownArrow, [NSString stringWithCharacters:&c length:1], flags);
    } else if ([name isEqual:@"delete"]) {
        key(kVK_Delete, @"\x7f", 0);
    } else if ([name isEqual:@"scroll"]) {
        [qn_editor scrollPoint:NSMakePoint(0, rest.doubleValue)];
    } else if ([name isEqual:@"hits"]) {
        hits();
    } else if ([name isEqual:@"linemoves"]) {
        line_moves();
    } else if ([name isEqual:@"compare"]) {
        compare();
    } else if ([name isEqual:@"timing"]) {
        qn_report([rest stringByAppendingString:@"/style"], qn_style_ns);
        qn_report([rest stringByAppendingString:@"/keystroke"], qn_key_ns);
        qn_style_ns = [NSMutableArray new];
        qn_key_ns = [NSMutableArray new];
        qn_timing = true;
    } else if ([name isEqual:@"jumps"]) {
        jumps();
    } else if ([name isEqual:@"hover"]) {
        if ([rest isEqual:@"1"]) [qn_panel.contentView mouseEntered:NSApp.currentEvent]; else [qn_panel.contentView mouseExited:NSApp.currentEvent];
    } else if ([name isEqual:@"look"]) {
        qn_panel.appearance = [rest isEqual:@"auto"] ? nil : [NSAppearance appearanceNamed:[rest isEqual:@"dark"] ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    } else if ([name isEqual:@"shot"]) {
        // The app draws its own window into an image, so this needs no Screen Recording permission.
        NSView *whole = qn_panel.contentView.superview;
        NSRect r = whole.bounds;
        NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:(NSInteger)NSWidth(r) * 2 pixelsHigh:(NSInteger)NSHeight(r) * 2
            bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        image = [image bitmapImageRepByRetaggingWithColorSpace:NSColorSpace.sRGBColorSpace];
        image.size = r.size;
        [whole cacheDisplayInRect:r toBitmapImageRep:image];
        bool ok = [[image representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:rest atomically:YES];
        fprintf(stderr, "shot ok=%d %s\n", ok, rest.UTF8String);
    } else if ([name isEqual:@"size"]) {
        NSArray *wh = [rest componentsSeparatedByString:@"x"];
        [qn_panel setContentSize:NSMakeSize([wh[0] doubleValue], [wh[1] doubleValue])];
    } else if ([name isEqual:@"quit"]) {
        qn_push(QN_QUIT, qn_now());
    }
}

bool qn_control(const uint8_t *path, size_t len) {
    static dispatch_source_t source;
    static NSMutableData *pending;
    char name[1024];
    if (len >= sizeof name) return false;
    memcpy(name, path, len);
    name[len] = 0;
    // Read and write, so that the FIFO never reports an end when a writer closes it.
    int fd = open(name, O_RDWR | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return false;
    pending = [NSMutableData new];
    source = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)fd, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(source, ^{
        char bytes[4096];
        ssize_t n;
        while ((n = read(fd, bytes, sizeof bytes)) > 0) [pending appendBytes:bytes length:(NSUInteger)n];
        const char *start = pending.bytes, *line_end;
        size_t used = 0;
        while ((line_end = memchr(start + used, '\n', pending.length - used))) {
            size_t n = (size_t)(line_end - start) - used;
            run([[NSString alloc] initWithBytes:start + used length:n encoding:NSUTF8StringEncoding]);
            used += n + 1;
        }
        [pending replaceBytesInRange:NSMakeRange(0, used) withBytes:NULL length:0];
    });
    dispatch_resume(source);
    return true;
}
