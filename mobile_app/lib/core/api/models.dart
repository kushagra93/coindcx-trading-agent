class TokenMetrics {
  final String symbol;
  final String name;
  final String chain;
  final double priceUsd;
  final double? priceChange5m;
  final double? priceChange1h;
  final double? priceChange6h;
  final double? priceChange24h;
  final double? volume24h;
  final double? liquidity;
  final double? marketCap;
  final double? fdv;
  final int? pairAgeHours;
  final String? address;
  final String? imageUrl;
  final int? boosts;
  final int? txnsBuys24h;
  final int? txnsSells24h;

  const TokenMetrics({
    required this.symbol,
    required this.name,
    required this.chain,
    required this.priceUsd,
    this.priceChange5m,
    this.priceChange1h,
    this.priceChange6h,
    this.priceChange24h,
    this.volume24h,
    this.liquidity,
    this.marketCap,
    this.fdv,
    this.pairAgeHours,
    this.address,
    this.imageUrl,
    this.boosts,
    this.txnsBuys24h,
    this.txnsSells24h,
  });

  factory TokenMetrics.fromJson(Map<String, dynamic> json) {
    return TokenMetrics(
      symbol: json['symbol'] as String? ?? '',
      name: json['name'] as String? ?? '',
      chain: json['chain'] as String? ?? '',
      priceUsd: (json['priceUsd'] as num?)?.toDouble()
          ?? (json['price'] as num?)?.toDouble()
          ?? 0.0,
      priceChange5m: (json['priceChange5m'] as num?)?.toDouble(),
      priceChange1h: (json['priceChange1h'] as num?)?.toDouble(),
      priceChange6h: (json['priceChange6h'] as num?)?.toDouble(),
      priceChange24h: (json['priceChange24h'] as num?)?.toDouble(),
      volume24h: (json['volume24h'] as num?)?.toDouble(),
      liquidity: (json['liquidity'] as num?)?.toDouble(),
      marketCap: (json['marketCap'] as num?)?.toDouble(),
      fdv: (json['fdv'] as num?)?.toDouble(),
      pairAgeHours: (json['pairAgeHours'] as num?)?.toInt()
          ?? (json['ageMinutes'] != null ? ((json['ageMinutes'] as num).toDouble() / 60).round() : null),
      address: json['address'] as String?,
      imageUrl: json['imageUrl'] as String?,
      boosts: (json['boosts'] as num?)?.toInt(),
      txnsBuys24h: (json['txnsBuys24h'] as num?)?.toInt(),
      txnsSells24h: (json['txnsSells24h'] as num?)?.toInt(),
    );
  }
}

class TokenAudit {
  final bool noMint;
  final bool noFreeze;
  final int burnt;
  final double top10HolderPct;
  final int insidersDetected;
  final int totalHolders;
  final double totalLiquidity;
  final double lpLockedPct;
  final int lpProviders;
  final String? creator;
  final double? creatorBalance;
  final String? deployPlatform;
  final bool rugged;
  final String? tokenCreatedAt;
  final String? pairAddress;
  final List<Map<String, dynamic>> risks;

  const TokenAudit({
    required this.noMint,
    required this.noFreeze,
    required this.burnt,
    required this.top10HolderPct,
    required this.insidersDetected,
    required this.totalHolders,
    required this.totalLiquidity,
    required this.lpLockedPct,
    required this.lpProviders,
    this.creator,
    this.creatorBalance,
    this.deployPlatform,
    required this.rugged,
    this.tokenCreatedAt,
    this.pairAddress,
    required this.risks,
  });

  factory TokenAudit.fromJson(Map<String, dynamic> json) {
    return TokenAudit(
      noMint: json['noMint'] as bool? ?? false,
      noFreeze: json['noFreeze'] as bool? ?? false,
      burnt: (json['burnt'] as num?)?.toInt() ?? 0,
      top10HolderPct: (json['top10HolderPct'] as num?)?.toDouble() ?? 0,
      insidersDetected: (json['insidersDetected'] as num?)?.toInt() ?? 0,
      totalHolders: (json['totalHolders'] as num?)?.toInt() ?? 0,
      totalLiquidity: (json['totalLiquidity'] as num?)?.toDouble() ?? 0,
      lpLockedPct: (json['lpLockedPct'] as num?)?.toDouble() ?? 0,
      lpProviders: (json['lpProviders'] as num?)?.toInt() ?? 0,
      creator: json['creator'] as String?,
      creatorBalance: (json['creatorBalance'] as num?)?.toDouble(),
      deployPlatform: json['deployPlatform'] as String?,
      rugged: json['rugged'] as bool? ?? false,
      tokenCreatedAt: json['tokenCreatedAt'] as String?,
      pairAddress: json['pairAddress'] as String?,
      risks: (json['risks'] as List<dynamic>?)
          ?.map((r) => r as Map<String, dynamic>)
          .toList() ?? [],
    );
  }
}

class ScreeningResult {
  final TokenMetrics metrics;
  final String verdict;
  final int score;
  final List<String> flags;
  final Map<String, dynamic>? security;
  final TokenAudit? audit;

  const ScreeningResult({
    required this.metrics,
    required this.verdict,
    required this.score,
    required this.flags,
    this.security,
    this.audit,
  });

  factory ScreeningResult.fromJson(Map<String, dynamic> json) {
    final tokenData = json['metrics'] as Map<String, dynamic>?
        ?? json['token'] as Map<String, dynamic>?
        ?? {};
    final grade = json['verdict'] as String?
        ?? json['grade'] as String?
        ?? '';
    final confidence = (json['aiConfidence'] as num?)?.toInt()
        ?? (json['score'] as num?)?.toInt()
        ?? (tokenData['rugScore'] as num?)?.toInt()
        ?? 0;
    final reasons = (json['flags'] as List<dynamic>?)?.cast<String>()
        ?? (json['reasons'] as List<dynamic>?)?.cast<String>()
        ?? [];

    return ScreeningResult(
      metrics: TokenMetrics.fromJson(tokenData),
      verdict: grade,
      score: confidence,
      flags: reasons,
      security: json['security'] as Map<String, dynamic>?,
      audit: json['audit'] != null
          ? TokenAudit.fromJson(json['audit'] as Map<String, dynamic>)
          : null,
    );
  }

  bool get isSafe => verdict == 'A' || verdict == 'B' || verdict == 'SAFE' || verdict == 'MODERATE';
  bool get isDangerous => verdict == 'F' || verdict == 'DANGEROUS';
}

class ChatMessage {
  final String text;
  final bool isUser;
  final List<ChatCard>? cards;
  final List<String>? suggestions;
  final DateTime timestamp;
  final bool isWelcome;

  const ChatMessage({
    required this.text,
    required this.isUser,
    this.cards,
    this.suggestions,
    required this.timestamp,
    this.isWelcome = false,
  });

  factory ChatMessage.fromApiResponse(Map<String, dynamic> json) {
    final rawCards = json['cards'] as List<dynamic>?;
    final cards = rawCards?.map((c) {
      final cardMap = c as Map<String, dynamic>;
      final type = cardMap['type'] as String? ?? '';
      final data = cardMap['data'];
      // Backend sends data as the direct payload (list for trending, map for others)
      Map<String, dynamic> flatData;
      if (data is Map<String, dynamic>) {
        flatData = data;
      } else if (data is List) {
        flatData = {'items': data};
      } else {
        flatData = {};
      }
      return ChatCard(type: type, title: cardMap['title'] as String?, data: flatData);
    }).toList();

    final suggestions = (json['suggestions'] as List<dynamic>?)?.cast<String>();

    return ChatMessage(
      text: json['text'] as String? ?? json['message'] as String? ?? '',
      isUser: false,
      cards: cards,
      suggestions: suggestions,
      timestamp: DateTime.now(),
    );
  }
}

class ChatCard {
  final String type;
  final String? title;
  final Map<String, dynamic> data;

  const ChatCard({required this.type, this.title, required this.data});

  factory ChatCard.fromJson(Map<String, dynamic> json) {
    return ChatCard(
      type: json['type'] as String? ?? '',
      title: json['title'] as String?,
      data: json['data'] as Map<String, dynamic>? ?? {},
    );
  }
}

class TradeQuote {
  final String symbol;
  final double price;
  final ScreeningResult? screening;

  const TradeQuote({required this.symbol, required this.price, this.screening});

  factory TradeQuote.fromJson(Map<String, dynamic> json) {
    return TradeQuote(
      symbol: json['symbol'] as String? ?? '',
      price: (json['price'] as num?)?.toDouble() ?? 0.0,
      screening: json['screening'] != null
          ? ScreeningResult.fromJson(json['screening'] as Map<String, dynamic>)
          : null,
    );
  }
}

class TradeRecord {
  final String id;
  final String symbol;
  final String side;
  final double amount;
  final double price;
  final String status;
  final String chain;
  final int timestamp;
  final String? txHash;
  final String? txUrl;
  final double costBasis;
  final int tradeCount;

  const TradeRecord({
    required this.id,
    required this.symbol,
    required this.side,
    required this.amount,
    required this.price,
    required this.status,
    required this.chain,
    required this.timestamp,
    this.txHash,
    this.txUrl,
    this.costBasis = 0,
    this.tradeCount = 1,
  });

  factory TradeRecord.fromJson(Map<String, dynamic> json) {
    return TradeRecord(
      id: json['id'] as String? ?? json['symbol'] as String? ?? '',
      symbol: json['symbol'] as String? ?? '',
      side: json['side'] as String? ?? '',
      amount: (json['amount'] as num?)?.toDouble()
          ?? (json['quantity'] as num?)?.toDouble()
          ?? 0.0,
      price: (json['price'] as num?)?.toDouble() ?? 0.0,
      status: json['status'] as String? ?? '',
      chain: json['chain'] as String? ?? '',
      timestamp: (json['timestamp'] as num?)?.toInt()
          ?? (json['lastBuyAt'] as num?)?.toInt()
          ?? (json['firstBuyAt'] as num?)?.toInt()
          ?? DateTime.now().millisecondsSinceEpoch,
      txHash: json['txHash'] as String?,
      txUrl: json['txUrl'] as String?,
      costBasis: (json['costBasis'] as num?)?.toDouble() ?? (json['amountUsd'] as num?)?.toDouble() ?? 0,
      tradeCount: (json['tradeCount'] as num?)?.toInt() ?? 1,
    );
  }
}

class WalletBalance {
  final String symbol;
  final double uiAmount;
  final String mint;

  const WalletBalance({required this.symbol, required this.uiAmount, required this.mint});

  factory WalletBalance.fromJson(Map<String, dynamic> json) {
    return WalletBalance(
      symbol: json['symbol'] as String? ?? '',
      uiAmount: (json['uiAmount'] as num?)?.toDouble() ?? 0,
      mint: json['mint'] as String? ?? '',
    );
  }
}

class WalletInfo {
  final String publicKey;
  final double sol;
  final List<WalletBalance> tokens;
  final String? viewUrl;

  const WalletInfo({required this.publicKey, required this.sol, required this.tokens, this.viewUrl});

  factory WalletInfo.fromJson(Map<String, dynamic> json) {
    final tokens = (json['tokens'] as List<dynamic>?)
        ?.map((t) => WalletBalance.fromJson(t as Map<String, dynamic>))
        .toList() ?? [];
    return WalletInfo(
      publicKey: json['publicKey'] as String? ?? '',
      sol: (json['sol'] as num?)?.toDouble() ?? 0,
      tokens: tokens,
      viewUrl: json['viewUrl'] as String?,
    );
  }
}

class EvmChainBalance {
  final String eth;
  final String usdc;
  final String hype;

  const EvmChainBalance({required this.eth, required this.usdc, this.hype = '0'});

  factory EvmChainBalance.fromJson(Map<String, dynamic> json) {
    return EvmChainBalance(
      eth: json['eth']?.toString() ?? '0',
      usdc: json['usdc']?.toString() ?? '0',
      hype: json['hype']?.toString() ?? '0',
    );
  }
}

class EvmWalletInfo {
  final String address;
  final Map<String, EvmChainBalance> chains;

  const EvmWalletInfo({required this.address, required this.chains});

  factory EvmWalletInfo.fromJson(Map<String, dynamic> json) {
    final chainsJson = json['chains'] as Map<String, dynamic>? ?? {};
    final chains = chainsJson.map((k, v) =>
      MapEntry(k, EvmChainBalance.fromJson(v as Map<String, dynamic>)));
    return EvmWalletInfo(address: json['address'] as String? ?? '', chains: chains);
  }
}

class HyperliquidPosition {
  final String coin;
  final double size;
  final double entryPrice;
  final double unrealizedPnl;

  const HyperliquidPosition({
    required this.coin,
    required this.size,
    required this.entryPrice,
    required this.unrealizedPnl,
  });

  factory HyperliquidPosition.fromJson(Map<String, dynamic> json) {
    return HyperliquidPosition(
      coin: json['coin'] as String? ?? '',
      size: double.tryParse(json['size']?.toString() ?? '') ?? 0,
      entryPrice: double.tryParse((json['entryPx'] ?? json['entryPrice'])?.toString() ?? '') ?? 0,
      unrealizedPnl: double.tryParse(json['unrealizedPnl']?.toString() ?? '') ?? 0,
    );
  }
}

class HyperliquidAccount {
  final String address;
  final bool mainnet;
  final String equity;
  final String available;
  final List<HyperliquidPosition> positions;

  const HyperliquidAccount({
    required this.address,
    required this.mainnet,
    required this.equity,
    required this.available,
    required this.positions,
  });

  factory HyperliquidAccount.fromJson(Map<String, dynamic> json) {
    final positions = (json['positions'] as List<dynamic>?)
        ?.map((p) => HyperliquidPosition.fromJson(p as Map<String, dynamic>))
        .toList() ?? [];
    return HyperliquidAccount(
      address: json['address'] as String? ?? '',
      mainnet: json['mainnet'] as bool? ?? false,
      equity: json['equity']?.toString() ?? '0',
      available: json['available']?.toString() ?? '0',
      positions: positions,
    );
  }
}

class PortfolioData {
  final List<TradeRecord> holdings;
  final List<TradeRecord> history;
  final double totalInvested;
  final double totalSold;
  final WalletInfo? wallet;
  final EvmWalletInfo? evmWallet;
  final HyperliquidAccount? hyperliquid;

  const PortfolioData({
    required this.holdings,
    required this.history,
    required this.totalInvested,
    required this.totalSold,
    this.wallet,
    this.evmWallet,
    this.hyperliquid,
  });

  factory PortfolioData.fromJson(Map<String, dynamic> json) {
    final holdings = (json['positions'] as List<dynamic>?)
        ?.map((p) => TradeRecord.fromJson(p as Map<String, dynamic>))
        .toList() ?? [];
    final history = (json['history'] as List<dynamic>?)
        ?.map((t) => TradeRecord.fromJson(t as Map<String, dynamic>))
        .toList() ?? [];
    final walletJson = json['wallet'] as Map<String, dynamic>?;
    final evmJson = json['evmWallet'] as Map<String, dynamic>?;
    final hlJson = json['hyperliquid'] as Map<String, dynamic>?;
    return PortfolioData(
      holdings: holdings,
      history: history,
      totalInvested: (json['totalInvested'] as num?)?.toDouble() ?? 0,
      totalSold: (json['totalSold'] as num?)?.toDouble() ?? 0,
      wallet: walletJson != null ? WalletInfo.fromJson(walletJson) : null,
      evmWallet: evmJson != null ? EvmWalletInfo.fromJson(evmJson) : null,
      hyperliquid: hlJson != null ? HyperliquidAccount.fromJson(hlJson) : null,
    );
  }
}
