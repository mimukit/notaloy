#import <AppKit/AppKit.h>

// `main.blood` has the same numbers.
enum { NT_TIMEOUT, NT_TOGGLE, NT_HIDE, NT_QUIT, NT_EDITED, NT_VISIBLE, NT_SHOW };
// `markdown.blood` has the same numbers.
enum { NT_BODY, NT_LIST = 7, NT_TASK, NT_TASK_DONE, NT_QUOTE, NT_CODE_LINE, NT_FENCE_OPEN, NT_FENCE_CLOSE };
enum { NT_MARK = 1, NT_BOLD = 2, NT_ITALIC = 4, NT_CODE = 8, NT_LINK = 16, NT_DONE = 32, NT_LEAD = 64, NT_GAP = 128, NT_BULLET = 256, NT_BOX = 512 };

void nt_push(uint64_t event, uint64_t at);
uint64_t nt_now(void);
bool nt_showing(void);
NSString *nt_item(void);
extern NSPanel *nt_panel;
extern NSTextView *nt_editor;
extern uint64_t nt_restyles;
extern NSRange nt_restyled;
// Timing for the test control: ns for the styling after a keystroke, and for the whole keystroke with it.
extern bool nt_timing;
extern NSMutableArray<NSNumber *> *nt_style_ns, *nt_key_ns;

// theme.m: every colour, font and distance.
typedef struct {
    CGFloat header, footer, margin, top, bottom, text_width;
    CGFloat indent, bullet_column, task_column, box, quote_indent, quote_bar, code_pad, tick;
} NTSpace;
extern const NTSpace nt_space;
extern const NSTimeInterval nt_fade;
typedef NS_ENUM(NSInteger, NTColor) { NTBack, NTText, NTHeading, NTDim, NTCodeBack, NTAccent, NTSelection };
NSColor *nt_color(NTColor role);
NSFont *nt_ui_font(CGFloat size, NSFontWeight weight);
// The text attributes for characters with these flags in a paragraph of this kind (kind + 256 * list level).
NSDictionary *nt_attributes(uint64_t line, uint64_t flags);
// The fixed height of a line in such a paragraph, and where its baseline is.
CGFloat nt_line_height(uint64_t line, CGFloat *baseline);
// The width of `# `, `## ` or `### `, which hangs in the margin.
CGFloat nt_heading_mark(uint64_t kind);

// layout.m: hides marks without changing the text.
extern NSString *const NTFlags; // NSNumber on characters
extern NSString *const NTLine;  // NSNumber on whole paragraphs
static inline bool nt_code(uint64_t line) { return (line & 255) >= NT_CODE_LINE; }
@interface NTLayout : NSLayoutManager <NSLayoutManagerDelegate>
@property (nonatomic) NSRange active; // the paragraphs that show their marks
@property (nonatomic) NSRange peek, peek_end; // more of them, only while a movement command runs
- (NSUInteger)boxAt:(NSPoint)point; // the `[` of the checkbox at this point of the container, or NSNotFound
- (NSRect)rectOfBox:(NSUInteger)character;
@end

// In markdown.blood.
extern uint64_t nt_paragraph(const uint16_t *text, size_t len, uint64_t in_code, uint16_t *flags, size_t cap);
extern uint64_t nt_address(const uint16_t *text, size_t len, uint64_t at);
extern uint64_t nt_title(const uint16_t *text, size_t len);
extern uint64_t nt_words(const uint16_t *text, size_t len);
