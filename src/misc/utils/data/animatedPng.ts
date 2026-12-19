const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * True when `buffer` is a PNG with an acTL chunk (APNG), including files named `.png`.
 * Walks chunk headers so compressed IDAT bytes cannot spoof the marker.
 */
export function isAnimatedPngBuffer(buffer: Buffer | Uint8Array | null | undefined): boolean {
    if (!buffer || buffer.length < 8) return false;
    const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;

    let offset = 8;
    while (offset + 8 <= bytes.length) {
        const length = bytes.readUInt32BE(offset);
        const type = bytes.toString('ascii', offset + 4, offset + 8);
        if (type === 'acTL') return true;
        if (type === 'IDAT' || type === 'IEND') return false;
        const next = offset + 12 + length;
        if (length < 0 || next <= offset || next > bytes.length) return false;
        offset = next;
    }
    return false;
}
