// Every colour, font and distance of the app.
#import "bridge.h"

const NTSpace nt_space = {
    .width = 560, .height = 400, .min_width = 380, .min_height = 260,
    .header = 38, .footer = 34, .margin = 40, .top = 14, .bottom = 20, .text_width = 680,
    .indent = 22, .bullet_column = 20, .task_column = 28, .box = 15,
    .quote_indent = 18, .quote_bar = 3, .code_pad = 14, .tick = 4,
};
const NSTimeInterval nt_fade = 0.13;

static const struct { uint32_t dark, light; } COLORS[] = {
    [NTBack] = {0x212226, 0xFBFAF8},
    [NTText] = {0xE8E8EA, 0x242426},
    [NTHeading] = {0xFFFFFF, 0x111113},
    [NTDim] = {0x8A8B91, 0x6B6B70}, // light was 75757A, which has only 4.39:1 on the background
    [NTCodeBack] = {0x2B2C31, 0xF0EEEA},
    [NTAccent] = {0xA3D14B, 0x4F7F12},
    [NTSelection] = {0x3F4148, 0xDDDBD5},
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
NSColor *nt_color(NTColor role) {
    static NSColor *made[sizeof COLORS / sizeof *COLORS];
    if (!made[role]) made[role] = [NSColor colorWithName:nil dynamicProvider:^NSColor *(NSAppearance *look) {
        bool dark = [[look bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]] isEqual:NSAppearanceNameDarkAqua];
        return rgb(dark ? COLORS[role].dark : COLORS[role].light);
    }];
    return made[role];
}

NSFont *nt_title_font(void) { return [NSFont systemFontOfSize:13 weight:NSFontWeightMedium]; }
NSFont *nt_count_font(void) { return [NSFont systemFontOfSize:12 weight:NSFontWeightRegular]; }

static int row(uint64_t line) {
    uint64_t kind = line & 255;
    return kind >= 1 && kind <= 6 ? (int)kind : nt_code(line) ? 7 : 0;
}

CGFloat nt_line_height(uint64_t line, CGFloat *baseline) {
    *baseline = TYPE[row(line)].baseline;
    return TYPE[row(line)].height;
}

static NSFont *font(int r, uint64_t flags, uint64_t kind) {
    CGFloat size = TYPE[r].size;
    if (r == 7) return [NSFont monospacedSystemFontOfSize:size weight:NSFontWeightRegular];
    bool heading = r > 0, bold = flags & NT_BOLD;
    if (flags & NT_CODE) return [NSFont monospacedSystemFontOfSize:round(size * 13 / 15) weight:heading || bold ? NSFontWeightSemibold : NSFontWeightRegular];
    // Smaller, so that a raw `- [x]` fits in the column of the checkbox.
    if ((kind == NT_TASK || kind == NT_TASK_DONE) && flags & (NT_GAP | NT_BOX | NT_LEAD)) size = 13;
    NSFontWeight weight = TYPE[r].weight_is_bold || (heading && bold) ? NSFontWeightBold : heading || bold ? NSFontWeightSemibold : NSFontWeightRegular;
    NSFont *plain = [NSFont systemFontOfSize:size weight:weight];
    if (!(flags & NT_ITALIC)) return plain;
    NSFontDescriptor *slanted = [plain.fontDescriptor fontDescriptorWithSymbolicTraits:plain.fontDescriptor.symbolicTraits | NSFontDescriptorTraitItalic];
    return [NSFont fontWithDescriptor:slanted size:size] ?: plain;
}

CGFloat nt_heading_mark(uint64_t kind) {
    static CGFloat widths[7];
    if (!widths[kind]) widths[kind] = ceil([[@"###### " substringFromIndex:6 - kind] sizeWithAttributes:@{NSFontAttributeName: font((int)kind, 0, kind)}].width);
    return widths[kind];
}

static NSParagraphStyle *paragraph(uint64_t line) {
    uint64_t kind = line & 255;
    int r = row(line);
    NSMutableParagraphStyle *p = [NSMutableParagraphStyle new];
    CGFloat first = nt_space.margin, rest = first, right = first;
    if (kind >= 1 && kind <= 6) first = MAX(0, first - nt_heading_mark(kind));
    if (kind >= NT_LIST && kind <= NT_TASK_DONE) rest += (line >> 8) * nt_space.indent + (kind == NT_LIST ? nt_space.bullet_column : nt_space.task_column);
    if (kind == NT_QUOTE) rest += nt_space.quote_indent;
    if (r == 7) { first += nt_space.code_pad; rest = first; right += nt_space.code_pad; }
    p.firstLineHeadIndent = first;
    p.headIndent = rest;
    p.tailIndent = -right;
    p.paragraphSpacingBefore = TYPE[r].before;
    p.paragraphSpacing = TYPE[r].after;
    return p;
}

NSDictionary *nt_attributes(uint64_t line, uint64_t flags) {
    static NSMutableDictionary<NSNumber *, NSDictionary *> *made;
    if (!made) made = [NSMutableDictionary new];
    NSNumber *key = @(line << 16 | flags);
    NSDictionary *found = made[key];
    if (found) return found;
    uint64_t kind = line & 255;
    bool dim = flags & (NT_MARK | NT_BULLET | NT_BOX | NT_GAP | NT_LEAD | NT_DONE);
    NTColor color = dim ? NTDim : flags & NT_LINK ? NTAccent : kind >= 1 && kind <= 6 ? NTHeading : NTText;
    // The marks of a task are one group with one small font.
    uint64_t shape = (kind == NT_TASK || kind == NT_TASK_DONE) && flags == NT_MARK ? NT_LEAD : flags;
    NSMutableDictionary *a = [@{NSFontAttributeName: font(row(line), shape, kind), NSForegroundColorAttributeName: nt_color(color),
        NSParagraphStyleAttributeName: paragraph(line), NTLine: @(line)} mutableCopy];
    if (flags) a[NTFlags] = @(flags);
    return made[key] = a;
}
