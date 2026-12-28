// Counts the pixels that differ by more than 8 of 255 between two images. Prints the count, or -1 when the sizes differ.
#import <AppKit/AppKit.h>
int main(int argc, char **argv) { @autoreleasepool {
    NSBitmapImageRep *image[2];
    for (int i = 0; i < 2; i++) image[i] = [NSBitmapImageRep imageRepWithData:[NSData dataWithContentsOfFile:@(argv[i + 1])]];
    long w = image[0].pixelsWide, h = image[0].pixelsHigh, samples = image[0].samplesPerPixel, count = 0;
    if (!image[0] || w != image[1].pixelsWide || h != image[1].pixelsHigh || samples != image[1].samplesPerPixel) { puts("-1"); return 1; }
    for (long y = 0; y < h; y++) for (long x = 0; x < w; x++) {
        unsigned char *a = image[0].bitmapData + y * image[0].bytesPerRow + x * samples, *b = image[1].bitmapData + y * image[1].bytesPerRow + x * samples;
        count += abs(a[0] - b[0]) > 8 || abs(a[1] - b[1]) > 8 || abs(a[2] - b[2]) > 8;
    }
    printf("%ld\n", count);
} }
