import {UUID} from "@opendaw/lib-std"

const MASK = 0xffffffffffffffffn
const PRIME = 0x100000001b3n
const BASIS_A = 0xcbf29ce484222325n
const BASIS_B = 0x84222325cbf29ce4n

const fnv1a = (name: string, basis: bigint): bigint => {
    let hash = basis
    for (const byte of new TextEncoder().encode(name)) {
        hash = ((hash ^ BigInt(byte)) * PRIME) & MASK
    }
    return hash
}

export const fixedUuid = (name: string): UUID.Bytes => {
    const bytes = new Uint8Array(16)
    const view = new DataView(bytes.buffer)
    view.setBigUint64(0, fnv1a(name, BASIS_A))
    view.setBigUint64(8, fnv1a(name, BASIS_B))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    return bytes as UUID.Bytes
}
