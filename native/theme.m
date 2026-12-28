// Every colour, font and distance of the app.
#import "quicknote.h"

const QNSpace qn_space = {
    .header = 38, .footer = 34, .margin = 40, .top = 14, .bottom = 20, .text_width = 680,
    .indent = 22, .bullet_column = 20, .task_column = 28, .box = 15,
    .quote_indent = 18, .quote_bar = 3, .code_pad = 14, .tick = 4,
};
const NSTimeInterval qn_fade = 0.13;

static const struct { uint32_t dark, light; } COLORS[] = {
    [QNBack] = {0x212226, 0xFBFAF8},
    [QNText] = {0xE8E8EA, 0x242426},
    [QNHeading] = {0xFFFFFF, 0x111113},
    [QNDim] = {0x8A8B91, 0x6B6B70}, // light was 75757A, which has only 4.39:1 on the background
    [QNCodeBack] = {0x2B2C31, 0xF0EEEA},
    [QNAccent] = {0xA3D14B, 0x4F7F12},
    [QNSelection] = {0x3F4148, 0xDDDBD5},
};

// Sizes: 0 is body, 1 to 6 are headings, 7 is code. The heights fit the Bangla system font, which is taller
// than the Latin one, so a line with Bangla is as high as any other.
static const struct { CGFloat size, weight_is_bold, height, baseline, before, after; } TYPE[] = {
    {15, 0, 23, 16.4, 0, 0},
    {26, 1, 40, 28.4, 8, 0},
    {20, 0, 31, 22, 8, 0},
    {17, 0, 27, 19, 5, 0},
    {15, 0, 23, 16.4, 4, 0},
    {15, 0, 23, 16.4, 4, 0},
    {15, 0, 23, 16.4, 4, 0},
    {13, 0, 20, 14.5, 0, 0},
};

static NSColor *rgb(uint32_t v) {
    return [NSColor colorWithSRGBRed:(v >> 16) / 255.0 green:(v >> 8 & 255) / 255.0 blue:(v & 255) / 255.0 alpha:1];
}

// Dynamic colours: AppKit asks again when the appearance changes.
NSColor *qn_color(QNColor role) {
    static NSColor *made[sizeof COLORS / sizeof *COLORS];
    if (!made[role]) made[role] = [NSColor colorWithName:nil dynamicProvider:^NSColor *(NSAppearance *look) {
        bool dark = [[look bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]] isEqual:NSAppearanceNameDarkAqua];
        return rgb(dark ? COLORS[role].dark : COLORS[role].light);
    }];
    return made[role];
}

NSFont *qn_ui_font(CGFloat size, NSFontWeight weight) { return [NSFont systemFontOfSize:size weight:weight]; }

static int row(uint64_t line) {
    uint64_t kind = line & 255;
    return kind >= 1 && kind <= 6 ? (int)kind : qn_code(line) ? 7 : 0;
}

CGFloat qn_line_height(uint64_t line, CGFloat *baseline) {
    *baseline = TYPE[row(line)].baseline;
    return TYPE[row(line)].height;
}

static NSFont *font(int r, uint64_t flags, uint64_t kind) {
    CGFloat size = TYPE[r].size;
    if (r == 7) return [NSFont monospacedSystemFontOfSize:size weight:NSFontWeightRegular];
    bool heading = r > 0, bold = flags & QN_BOLD;
    if (flags & QN_CODE) return [NSFont monospacedSystemFontOfSize:round(size * 13 / 15) weight:heading || bold ? NSFontWeightSemibold : NSFontWeightRegular];
    // Smaller, so that a raw `- [x]` fits in the column of the checkbox.
    if ((kind == QN_TASK || kind == QN_TASK_DONE) && flags & (QN_GAP | QN_BOX | QN_LEAD)) size = 13;
    NSFontWeight weight = TYPE[r].weight_is_bold || (heading && bold) ? NSFontWeightBold : heading || bold ? NSFontWeightSemibold : NSFontWeightRegular;
    NSFont *plain = [NSFont systemFontOfSize:size weight:weight];
    if (!(flags & QN_ITALIC)) return plain;
    NSFontDescriptor *slanted = [plain.fontDescriptor fontDescriptorWithSymbolicTraits:plain.fontDescriptor.symbolicTraits | NSFontDescriptorTraitItalic];
    return [NSFont fontWithDescriptor:slanted size:size] ?: plain;
}

CGFloat qn_heading_mark(uint64_t kind) {
    static CGFloat widths[7];
    if (!widths[kind]) widths[kind] = ceil([[@"###### " substringFromIndex:6 - kind] sizeWithAttributes:@{NSFontAttributeName: font((int)kind, 0, kind)}].width);
    return widths[kind];
}

static NSParagraphStyle *paragraph(uint64_t line) {
    uint64_t kind = line & 255;
    int r = row(line);
    NSMutableParagraphStyle *p = [NSMutableParagraphStyle new];
    CGFloat first = qn_space.margin, rest = first, right = first;
    if (kind >= 1 && kind <= 6) first = MAX(0, first - qn_heading_mark(kind));
    if (kind >= QN_LIST && kind <= QN_TASK_DONE) rest += (line >> 8) * qn_space.indent + (kind == QN_LIST ? qn_space.bullet_column : qn_space.task_column);
    if (kind == QN_QUOTE) rest += qn_space.quote_indent;
    if (r == 7) { first += qn_space.code_pad; rest = first; right += qn_space.code_pad; }
    p.firstLineHeadIndent = first;
    p.headIndent = rest;
    p.tailIndent = -right;
    p.paragraphSpacingBefore = TYPE[r].before;
    p.paragraphSpacing = TYPE[r].after;
    return p;
}

NSDictionary *qn_attributes(uint64_t line, uint64_t flags) {
    static NSMutableDictionary<NSNumber *, NSDictionary *> *made;
    if (!made) made = [NSMutableDictionary new];
    NSNumber *key = @(line << 16 | flags);
    NSDictionary *found = made[key];
    if (found) return found;
    uint64_t kind = line & 255;
    bool dim = flags & (QN_MARK | QN_BULLET | QN_BOX | QN_GAP | QN_LEAD | QN_DONE);
    QNColor color = dim ? QNDim : flags & QN_LINK ? QNAccent : kind >= 1 && kind <= 6 ? QNHeading : QNText;
    // The marks of a task are one group with one small font.
    uint64_t shape = (kind == QN_TASK || kind == QN_TASK_DONE) && flags == QN_MARK ? QN_LEAD : flags;
    NSMutableDictionary *a = [@{NSFontAttributeName: font(row(line), shape, kind), NSForegroundColorAttributeName: qn_color(color),
        NSParagraphStyleAttributeName: paragraph(line), QNLine: @(line)} mutableCopy];
    if (flags) a[QNFlags] = @(flags);
    return made[key] = a;
}
