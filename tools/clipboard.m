// Holds everything on the clipboard in memory, and puts it back when stdin gets a line or ends. Writes nothing to disk.
#import <AppKit/AppKit.h>
int main(void) { @autoreleasepool {
    NSPasteboard *board = NSPasteboard.generalPasteboard;
    NSMutableArray *kept = [NSMutableArray new];
    for (NSPasteboardItem *item in board.pasteboardItems) {
        NSPasteboardItem *copy = [NSPasteboardItem new];
        for (NSPasteboardType type in item.types) { NSData *data = [item dataForType:type]; if (data) [copy setData:data forType:type]; }
        [kept addObject:copy];
    }
    puts("held"); fflush(stdout);
    getchar();
    [board clearContents];
    if (kept.count) [board writeObjects:kept];
    puts("restored");
} }
