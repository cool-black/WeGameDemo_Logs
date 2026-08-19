#!/usr/bin/env python3
"""Decrypt a file encrypted with a repeating single-byte XOR key."""

from __future__ import annotations

import argparse
from pathlib import Path


DEFAULT_KEY = 0x73
CHUNK_SIZE = 1024 * 1024


def parse_key(value: str) -> int:
    """Accept hexadecimal (0x73), decimal (115), or a single character (s)."""
    if len(value) == 1 and not value.isdigit():
        return ord(value)

    try:
        key = int(value, 0)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            "密钥必须是 0x00-0xff、0-255，或一个单字节字符"
        ) from exc

    if not 0 <= key <= 0xFF:
        raise argparse.ArgumentTypeError("密钥必须在 0x00 到 0xff 之间")
    return key


def xor_file(source: Path, destination: Path, key: int) -> None:
    source = source.resolve()
    destination = destination.resolve()

    if source == destination:
        raise ValueError("输入文件和输出文件不能相同")
    if not source.is_file():
        raise FileNotFoundError(f"找不到输入文件: {source}")

    destination.parent.mkdir(parents=True, exist_ok=True)
    translation = bytes(byte ^ key for byte in range(256))

    with source.open("rb") as input_file, destination.open("wb") as output_file:
        while chunk := input_file.read(CHUNK_SIZE):
            output_file.write(chunk.translate(translation))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="使用单字节 XOR 密钥解密文件（XOR 加密与解密操作相同）"
    )
    parser.add_argument("input", type=Path, help="待解密文件")
    parser.add_argument("output", type=Path, nargs="?", help="输出文件")
    parser.add_argument(
        "--key",
        type=parse_key,
        default=DEFAULT_KEY,
        help="密钥，支持 0x73、115 或 s（默认: 0x73）",
    )
    return parser


def main() -> int:
    args = build_parser().parse_args()
    output = args.output or args.input.with_name(f"{args.input.stem}.decrypted{args.input.suffix}")

    try:
        xor_file(args.input, output, args.key)
    except (OSError, ValueError) as exc:
        print(f"错误: {exc}")
        return 1

    print(f"解密完成: {output.resolve()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
