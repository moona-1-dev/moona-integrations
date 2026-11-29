// Compiled ABI of MoonaAcrossV3Adapter, the funding adapter behind MoonaBaseIngress. Do not edit.
// Regenerated from the protocol repository by scripts/sync-core.ts.
export const moonaAcrossV3AdapterAbi = [
  {
    "type": "constructor",
    "inputs": [
      {
        "name": "ingress_",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "sourcePool_",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "destinationPool_",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "inputWETH_",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "outputWETH_",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "destinationChain_",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "deposit",
    "inputs": [
      {
        "name": "r",
        "type": "tuple",
        "internalType": "struct MoonaXchainTypes.Request",
        "components": [
          {
            "name": "sourceChain",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "ingress",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "destinationChain",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "receiver",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "factory",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "creator",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "nonce",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "principal",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "executionBudget",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "executionReward",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "expiry",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "executor",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "launch",
            "type": "tuple",
            "internalType": "struct MoonaFactory.LaunchRequest",
            "components": [
              {
                "name": "name",
                "type": "string",
                "internalType": "string"
              },
              {
                "name": "symbol",
                "type": "string",
                "internalType": "string"
              },
              {
                "name": "metadataURI",
                "type": "string",
                "internalType": "string"
              },
              {
                "name": "metadataHash",
                "type": "bytes32",
                "internalType": "bytes32"
              },
              {
                "name": "creatorTaxBps",
                "type": "uint256",
                "internalType": "uint256"
              },
              {
                "name": "allocationBps",
                "type": "uint256",
                "internalType": "uint256"
              },
              {
                "name": "userSalt",
                "type": "bytes32",
                "internalType": "bytes32"
              },
              {
                "name": "anchorMetadata",
                "type": "bool",
                "internalType": "bool"
              }
            ]
          },
          {
            "name": "action",
            "type": "uint8",
            "internalType": "enum MoonaXchainTypes.Action"
          },
          {
            "name": "refundTo",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "buy",
            "type": "tuple",
            "internalType": "struct MoonaXchainTypes.BuyParams",
            "components": [
              {
                "name": "token",
                "type": "address",
                "internalType": "address"
              },
              {
                "name": "minOut",
                "type": "uint256",
                "internalType": "uint256"
              },
              {
                "name": "recipient",
                "type": "address",
                "internalType": "address"
              }
            ]
          }
        ]
      },
      {
        "name": "refundEscrow",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "quote",
        "type": "bytes",
        "internalType": "bytes"
      }
    ],
    "outputs": [
      {
        "name": "t",
        "type": "tuple",
        "internalType": "struct MoonaXchainTypes.Ticket",
        "components": [
          {
            "name": "sourcePool",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "destinationPool",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "destinationChain",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "relay",
            "type": "tuple",
            "internalType": "struct MoonaXchainTypes.RelayData",
            "components": [
              {
                "name": "depositor",
                "type": "bytes32",
                "internalType": "bytes32"
              },
              {
                "name": "recipient",
                "type": "bytes32",
                "internalType": "bytes32"
              },
              {
                "name": "exclusiveRelayer",
                "type": "bytes32",
                "internalType": "bytes32"
              },
              {
                "name": "inputToken",
                "type": "bytes32",
                "internalType": "bytes32"
              },
              {
                "name": "outputToken",
                "type": "bytes32",
                "internalType": "bytes32"
              },
              {
                "name": "inputAmount",
                "type": "uint256",
                "internalType": "uint256"
              },
              {
                "name": "outputAmount",
                "type": "uint256",
                "internalType": "uint256"
              },
              {
                "name": "originChainId",
                "type": "uint256",
                "internalType": "uint256"
              },
              {
                "name": "depositId",
                "type": "uint256",
                "internalType": "uint256"
              },
              {
                "name": "fillDeadline",
                "type": "uint32",
                "internalType": "uint32"
              },
              {
                "name": "exclusivityDeadline",
                "type": "uint32",
                "internalType": "uint32"
              },
              {
                "name": "message",
                "type": "bytes",
                "internalType": "bytes"
              }
            ]
          }
        ]
      }
    ],
    "stateMutability": "payable"
  },
  {
    "type": "function",
    "name": "destinationChain",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "destinationPool",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "ingress",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "inputWETH",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "outputWETH",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "sourcePool",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "error",
    "name": "InvalidDeposit",
    "inputs": []
  }
] as const;
