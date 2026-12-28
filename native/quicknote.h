#import <AppKit/AppKit.h>

// `main.blood` has the same numbers.
enum { QN_TIMEOUT, QN_TOGGLE, QN_HIDE, QN_QUIT, QN_EDITED, QN_VISIBLE, QN_SHOW };
// `markdown.blood` has the same numbers.
enum { QN_BODY, QN_LIST = 7, QN_TASK, QN_TASK_DONE, QN_QUOTE, QN_CODE_LINE, QN_FENCE_OPEN, QN_FENCE_CLOSE };
enum { QN_MARK = 1, QN_BOLD = 2, QN_ITALIC = 4, QN_CODE = 8, QN_LINK = 16, QN_DONE = 32, QN_LEAD = 64, QN_GAP = 128, QN_BULLET = 256, QN_BOX = 512 };

void qn_push(uint64_t event, uint64_t at);
uint64_t qn_now(void);
bool qn_showing(void);
NSString *qn_item(void);
extern NSPanel *qn_panel;
extern NSTextView *qn_editor;
extern uint64_t qn_restyles;
extern NSRange qn_restyled;
// Timing for the test control: ns for the styling after a keystroke, and for the whole keystroke with it.
extern bool qn_timing;
extern NSMutableArray<NSNumber *> *qn_style_ns, *qn_key_ns;

// theme.m: every colour, font and distance.
typedef struct {
    CGFloat header, footer, margin, top, bottom, text_width;
    CGFloat indent, bullet_column, task_column, box, quote_indent, quote_bar, code_pad, tick;
} QNSpace;
extern const QNSpace qn_space;
extern const NSTimeInterval qn_fade;
typedef NS_ENUM(NSInteger, QNColor) { QNBack, QNText, QNHeading, QNDim, QNCodeBack, QNAccent, QNSelection };
NSColor *qn_color(QNColor role);
NSFont *qn_ui_font(CGFloat size, NSFontWeight weight);
// The text attributes for characters with these flags in a paragraph of this kind (kind + 256 * list level).
NSDictionary *qn_attributes(uint64_t line, uint64_t flags);
// The fixed height of a line in such a paragraph, and where its baseline is.
CGFloat qn_line_height(uint64_t line, CGFloat *baseline);
// The width of `# `, `## ` or `### `, which hangs in the margin.
CGFloat qn_heading_mark(uint64_t kind);

// layout.m: hides marks without changing the text.
extern NSString *const QNFlags; // NSNumber on characters
extern NSString *const QNLine;  // NSNumber on whole paragraphs
static inline bool qn_code(uint64_t line) { return (line & 255) >= QN_CODE_LINE; }
@interface QNLayout : NSLayoutManager <NSLayoutManagerDelegate>
@property (nonatomic) NSRange active; // the paragraphs that show their marks
@property (nonatomic) NSRange peek, peek_end; // more of them, only while a movement command runs
- (NSUInteger)boxAt:(NSPoint)point; // the `[` of the checkbox at this point of the container, or NSNotFound
- (NSRect)rectOfBox:(NSUInteger)character;
@end

// In markdown.blood.
extern uint64_t qn_paragraph(const uint16_t *text, size_t len, uint64_t in_code, uint16_t *flags, size_t cap);
extern uint64_t qn_address(const uint16_t *text, size_t len, uint64_t at);
extern uint64_t qn_title(const uint16_t *text, size_t len);
extern uint64_t qn_words(const uint16_t *text, size_t len);
