// encode <frames folder> <count> <fps> <output.mp4>
#import <AVFoundation/AVFoundation.h>
#import <ImageIO/ImageIO.h>

static void fail(NSString *why) { fprintf(stderr, "%s\n", why.UTF8String); exit(1); }

int main(int argc, char **argv) {
    @autoreleasepool {
        const int w = 1280, h = 720, count = atoi(argv[2]), fps = atoi(argv[3]);
        NSString *folder = @(argv[1]);
        NSURL *out = [NSURL fileURLWithPath:@(argv[4])];
        [NSFileManager.defaultManager removeItemAtURL:out error:nil];
        NSError *error = nil;
        AVAssetWriter *writer = [AVAssetWriter assetWriterWithURL:out fileType:AVFileTypeMPEG4 error:&error];
        if (!writer) fail(error.description);
        writer.shouldOptimizeForNetworkUse = YES;
        AVAssetWriterInput *input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:@{
            AVVideoCodecKey: AVVideoCodecTypeH264, AVVideoWidthKey: @(w), AVVideoHeightKey: @(h),
            AVVideoCompressionPropertiesKey: @{ AVVideoAverageBitRateKey: @1200000, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel },
        }];
        AVAssetWriterInputPixelBufferAdaptor *adaptor = [AVAssetWriterInputPixelBufferAdaptor
            assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input sourcePixelBufferAttributes:@{
                (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
                (id)kCVPixelBufferWidthKey: @(w), (id)kCVPixelBufferHeightKey: @(h) }];
        [writer addInput:input];
        if (![writer startWriting]) fail(writer.error.description);
        [writer startSessionAtSourceTime:kCMTimeZero];
        CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        for (int i = 0; i < count; i++) @autoreleasepool {
            NSURL *url = [NSURL fileURLWithPath:[folder stringByAppendingFormat:@"/%05d.jpg", i]];
            CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
            CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0, NULL) : NULL;
            if (!image) fail([@"missing frame " stringByAppendingString:url.path]);
            while (!input.readyForMoreMediaData) usleep(2000);
            CVPixelBufferRef buffer = NULL;
            CVPixelBufferPoolCreatePixelBuffer(NULL, adaptor.pixelBufferPool, &buffer);
            CVPixelBufferLockBaseAddress(buffer, 0);
            CGContextRef ctx = CGBitmapContextCreate(CVPixelBufferGetBaseAddress(buffer), w, h, 8, CVPixelBufferGetBytesPerRow(buffer),
                rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
            CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), image);
            CGContextRelease(ctx);
            CVPixelBufferUnlockBaseAddress(buffer, 0);
            if (![adaptor appendPixelBuffer:buffer withPresentationTime:CMTimeMake(i, fps)]) fail(writer.error.description);
            CVPixelBufferRelease(buffer); CGImageRelease(image); CFRelease(source);
        }
        [input markAsFinished];
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
        dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
        if (writer.status != AVAssetWriterStatusCompleted) fail(writer.error.description);
    }
}
