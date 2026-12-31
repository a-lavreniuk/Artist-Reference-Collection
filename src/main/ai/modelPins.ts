// SHA-256 from the Hugging Face LFS metadata or the configuration bytes at each pinned revision.
export const MODEL_PINS = {
  "search-siglip2": {
    "revision": "dedd1e35000301332db9d8d769b3c0f9d5af72ad",
    "files": {
      "config.json": {
        "size": 435,
        "sha256": "e43a9f7692d3819886a82cb2097048258d444f123c67d37ec825f9345b019cf2"
      },
      "preprocessor_config.json": {
        "size": 394,
        "sha256": "9b36b57ebaf20f09bf4c22100ccc21877ea6bfe5aead0c00c59f8af8ccefacfc"
      },
      "tokenizer_config.json": {
        "size": 47240,
        "sha256": "7c3a247599e741bceba1a3fe0285aea88d1044dc1fad2caa1e48cdd9fd25f630"
      },
      "tokenizer.json": {
        "size": 34363039,
        "sha256": "cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322"
      },
      "onnx/text_model_quantized.onnx": {
        "size": 283438275,
        "sha256": "3a0603d3a00c05a80a6ded4743c16aaac7b1e62cdcc7e362e7ce418659b96400"
      },
      "onnx/vision_model_quantized.onnx": {
        "size": 94553333,
        "sha256": "5f2b401c1a4fc095702a5d45348e17ad46c4f87064085365b43c6e8eaa5c0070"
      }
    }
  },
  "search-embed-2b": {
    "revision": "df67dfeb6e1ff4005a04714a3e76eb8143537a91",
    "files": {
      "Qwen.Qwen3-VL-Embedding-2B.Q6_K.gguf": {
        "size": 1417756256,
        "sha256": "2a1b982bc7a17dfe3eae54f4c535c54a959257068cb2ce75e0f20ea2e98f4b3d"
      },
      "mmproj-Qwen.Qwen3-VL-Embedding-2B.f16.gguf": {
        "size": 819395136,
        "sha256": "3f89a7768ffa6606935319f71bf56bb71871249ba549bf1080a0caea7a088613"
      }
    }
  },
  "search-embed-8b": {
    "revision": "7250ffb505f103463c824bc0875f3ee0d1b8225d",
    "files": {
      "Qwen3-VL-Embedding-8B.Q4_K_M.gguf": {
        "size": 4677725440,
        "sha256": "a81ec5d9211f03a51369ab1e858f750eabc84a41bec19e129f3d4a0659faf1c7"
      },
      "Qwen3-VL-Embedding-8B.mmproj-f16.gguf": {
        "size": 1159030304,
        "sha256": "c507828405f645670c829be93fa57fb890af5b7abbe2583435f4a8042d1f8ba8"
      }
    }
  },
  "caption": {
    "revision": "cc8afd4bea64f2f91703708e20bd3e2847a6440e",
    "files": {
      "Qwen3-VL-4B-Instruct-Q4_K_M.gguf": {
        "size": 2497282336,
        "sha256": "d4dcd426bfba75752a312b266b80fec8136fbaca13c62d93b7ac41fa67f0492b"
      },
      "mmproj-F16.gguf": {
        "size": 836180640,
        "sha256": "1b9f4e92f0fbda14d7d7b58baed86039b8a980fe503d9d6a9393f25c0028f1fc"
      }
    }
  }
} as const;
