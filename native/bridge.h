// What the files of this folder share, and both sides of the bridge to Blood.
//
// The rules are the same as in src/bridge.blood:
// - Thread: everything runs on the main thread. `nt_wait` runs the event loop, and events reach Blood only as its result.
// - Memory: a buffer from Blood is valid only during the call. The functions that fill `out` return the length that
//   they need, and write only when `cap` is large enough. Nobody frees memory of the other side.
// - Errors: a function that can fail says so in its result and changes nothing. No Objective-C exception may leave it.
// - Privacy: no text of the note goes to a log.
#import <AppKit/AppKit.h>

// ---- Shared with src/bridge.blood and src/markdown.blood, with the same numbers there

enum { NT_DEADLINE, NT_TOGGLE, NT_HIDE, NT_QUIT, NT_EDITED, NT_VISIBLE, NT_SHOW };
enum { NT_BODY, NT_LIST = 7, NT_TASK, NT_TASK_DONE, NT_QUOTE, NT_CODE_LINE, NT_FENCE_OPEN, NT_FENCE_CLOSE };
enum { NT_MARK = 1, NT_BOLD = 2, NT_ITALIC = 4, NT_CODE = 8, NT_LINK = 16, NT_DONE = 32, NT_LEAD = 64, NT_GAP = 128, NT_BULLET = 256, NT_BOX = 512 };

// ---- Blood functions that AppKit calls. They are pure: they read `text`, fill `out` and keep nothing.

extern uint64_t nt_paragraph(const uint16_t *text, size_t len, uint64_t in_code, uint16_t *flags, size_t cap);
extern uint64_t nt_address(const uint16_t *text, size_t len, uint64_t at);
extern uint64_t nt_title(const uint16_t *text, size_t len, uint16_t *out, size_t cap);
extern uint64_t nt_words(const uint16_t *text, size_t len);

// ---- app.m: the event queue, the hotkey and the Edit menu

// Adds an event for Blood and wakes `nt_wait`. `at` is when it happened, from `nt_now`.
void nt_push(uint64_t event, uint64_t at);
uint64_t nt_now(void); // monotonic ns
void nt_release_hotkey(void);
void nt_make_menu(void);

// ---- restart.m

void nt_wait_for_parent(void);

// ---- status.m: the menu bar item

void nt_make_status(void);
void nt_status_notice(NSString *text); // empty for none

// ---- window.m: the panel and what is around the text

extern NSPanel *nt_panel;
bool nt_showing(void);
void nt_make_window(NSScrollView *scroll, NSResponder *first);
void nt_text_changed(void); // updates the title and the word count

// ---- editor.m: the text view

extern NSTextView *nt_editor;
extern NSRange nt_restyled; // what the last styling touched
extern uint64_t nt_restyles;
@interface NTTextView : NSTextView
- (void)styleChanges;
@end

// ---- layout.m: hides marks without changing the text

extern NSString *const NTFlags; // NSNumber on characters
extern NSString *const NTLine;  // NSNumber on whole paragraphs: the kind plus 256 times the list level
static inline bool nt_code(uint64_t line) { return (line & 255) >= NT_CODE_LINE; }
@interface NTLayout : NSLayoutManager <NSLayoutManagerDelegate>
@property (nonatomic) NSRange active; // the paragraphs that show their marks
@property (nonatomic) NSRange peek, peek_end; // more of them, only while a movement command runs
- (NSUInteger)boxAt:(NSPoint)point; // the `[` of the checkbox at this point of the container, or NSNotFound
- (NSRect)rectOfBox:(NSUInteger)character;
@end

// ---- theme.m: every colour, font and distance

typedef struct {
    CGFloat width, height, min_width, min_height; // of the window
    CGFloat header, footer, margin, top, bottom, text_width;
    CGFloat indent, bullet_column, task_column, box, quote_indent, quote_bar, code_pad, tick;
} NTSpace;
extern const NTSpace nt_space;
extern const NSTimeInterval nt_fade;
typedef NS_ENUM(NSInteger, NTColor) { NTBack, NTText, NTHeading, NTDim, NTCodeBack, NTAccent, NTSelection };
NSColor *nt_color(NTColor role);
NSFont *nt_title_font(void);
NSFont *nt_count_font(void);
// The text attributes for characters with these flags in a paragraph of this kind.
NSDictionary *nt_attributes(uint64_t line, uint64_t flags);
// The fixed height of a line in such a paragraph, and where its baseline is.
CGFloat nt_line_height(uint64_t line, CGFloat *baseline);
// The width of `# `, `## ` or `### `, which hangs in the margin.
CGFloat nt_heading_mark(uint64_t kind);

#ifdef NOTALOY_TEST
void nt_test_start(void); // tests/control.m
#endif
